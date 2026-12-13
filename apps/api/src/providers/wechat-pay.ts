import {
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import { ApiError } from '../common/http';

const host = 'https://api.mch.weixin.qq.com';
const requestLifetime = 300;
const maxBillBytes = 64 * 1024 * 1024;
const currency = 'CNY';
const billPattern = /^\d{4}-\d{2}-\d{2}$/;
const merchantNumber = /^[a-zA-Z0-9_-]{1,32}$/;
const channelNumber = /^[A-Za-z0-9_-]{1,64}$/;

export type WechatPaySettings = {
  appId: string;
  merchantId: string;
  merchantSerial: string;
  merchantPrivateKey: string | KeyObject;
  platformKeys: Readonly<Record<string, string | KeyObject>>;
  apiV3Key: string;
  notifyUrl: string;
};

export type WechatNotice =
  | { kind: 'payment'; paymentNo: string; transactionId: string; total: bigint; paidAt: Date }
  | {
      kind: 'refund';
      paymentNo: string;
      transactionId: string;
      refundNo: string;
      refundId: string;
      total: bigint;
      refund: bigint;
      state: 'succeeded' | 'failed';
    };

export type WechatRefund = {
  paymentNo: string;
  refundNo: string;
  total: bigint;
  refund: bigint;
};

type WechatSplit = {
  transactionId: string;
  splitNo: string;
  receiver: string;
  receiverType: 'MERCHANT_ID' | 'PERSONAL_OPENID';
  income: bigint;
};

type BillDescriptor = { download_url?: string; hash_type?: string; hash_value?: string };
type ProviderSplit = {
  transaction_id?: string;
  out_order_no?: string;
  order_id?: string;
  state?: string;
  receivers?: Array<{ account?: string; type?: string; amount?: number; result?: string }>;
};

export class WechatRequestError extends Error {
  constructor(readonly code: 'resource_missing' | 'provider_failure') {
    super('WeChat Pay request failed');
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid WeChat data');
  return value as Record<string, unknown>;
}

function readId(value: unknown, pattern = channelNumber) {
  if (typeof value !== 'string' || !pattern.test(value))
    throw new Error('Invalid WeChat identifier');
  return value;
}

function cents(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw new Error('Invalid WeChat amount');
  return BigInt(value);
}

function integerCents(value: bigint) {
  const n = Number(value);
  if (value <= 0n || !Number.isSafeInteger(n)) throw new Error('Invalid WeChat amount');
  return n;
}

function signedValue(value: string | null, pattern: RegExp) {
  if (!value || !pattern.test(value)) throw new Error('Missing WeChat signature data');
  return value;
}

export class WechatPay {
  private readonly merchantKey: KeyObject;
  private readonly platformKeys: ReadonlyMap<string, KeyObject>;
  private readonly apiKey: Buffer;

  constructor(
    private readonly settings: WechatPaySettings,
    private readonly transport: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.merchantKey =
      typeof settings.merchantPrivateKey === 'string'
        ? createPrivateKey(settings.merchantPrivateKey)
        : settings.merchantPrivateKey;
    this.platformKeys = new Map(
      Object.entries(settings.platformKeys).map(([id, key]) => [
        id,
        typeof key === 'string' ? createPublicKey(key) : key,
      ]),
    );
    this.apiKey = Buffer.from(settings.apiV3Key, 'utf8');
    const notify = URL.parse(settings.notifyUrl);
    if (
      !/^wx[A-Za-z0-9]{16}$/.test(settings.appId) ||
      !/^\d{6,20}$/.test(settings.merchantId) ||
      !/^[A-Fa-f0-9]{8,64}$/.test(settings.merchantSerial) ||
      this.apiKey.length !== 32 ||
      !notify ||
      notify.protocol !== 'https:' ||
      notify.username ||
      notify.password ||
      notify.search ||
      notify.hash ||
      !this.platformKeys.size ||
      this.merchantKey.asymmetricKeyType !== 'rsa' ||
      [...this.platformKeys].some(
        ([id, key]) => !/^[A-Za-z0-9_]{8,128}$/.test(id) || key.asymmetricKeyType !== 'rsa',
      )
    )
      throw new Error('Invalid WeChat Pay configuration');
  }

  async appPayment(payment: {
    paymentNo: string;
    amount: bigint;
    expiresAt: Date;
    sharing?: boolean;
  }) {
    const prepay = await this.json<{ prepay_id?: string }>('POST', '/v3/pay/transactions/app', {
      appid: this.settings.appId,
      mchid: this.settings.merchantId,
      description: '技能服务订单',
      out_trade_no: readId(payment.paymentNo, merchantNumber),
      time_expire: payment.expiresAt.toISOString().replace(/\.\d{3}Z$/, '+00:00'),
      notify_url: this.settings.notifyUrl,
      amount: { total: integerCents(payment.amount), currency },
      settle_info: { profit_sharing: payment.sharing !== false },
    });
    const prepayId = readId(prepay.prepay_id, /^[A-Za-z0-9_-]{1,128}$/);
    const timestamp = String(this.seconds());
    const nonce = this.nonce();
    return {
      appid: this.settings.appId,
      partnerid: this.settings.merchantId,
      prepayid: prepayId,
      package: 'Sign=WXPay',
      noncestr: nonce,
      timestamp,
      sign: this.sign([this.settings.appId, timestamp, nonce, prepayId, ''].join('\n')),
    };
  }

  decodeNotice(raw: Buffer, headers: Headers): WechatNotice {
    try {
      this.checkSignature(raw, headers);
      const outer = record(JSON.parse(raw.toString('utf8')));
      const encrypted = record(outer.resource);
      if (outer.resource_type !== 'encrypt-resource' || encrypted.algorithm !== 'AEAD_AES_256_GCM')
        throw new Error('Unexpected WeChat encryption');
      const nonce = encrypted.nonce;
      const associated = encrypted.associated_data ?? '';
      if (
        typeof nonce !== 'string' ||
        Buffer.byteLength(nonce) !== 12 ||
        typeof associated !== 'string' ||
        typeof encrypted.ciphertext !== 'string'
      )
        throw new Error('Invalid WeChat encrypted data');
      const ciphertext = Buffer.from(encrypted.ciphertext, 'base64');
      if (ciphertext.length <= 16) throw new Error('Invalid WeChat encrypted data');
      const decipher = createDecipheriv('aes-256-gcm', this.apiKey, Buffer.from(nonce));
      decipher.setAAD(Buffer.from(associated));
      decipher.setAuthTag(ciphertext.subarray(-16));
      const plaintext = Buffer.concat([
        decipher.update(ciphertext.subarray(0, -16)),
        decipher.final(),
      ]);
      const data = record(JSON.parse(plaintext.toString('utf8')));
      if (data.mchid !== this.settings.merchantId) throw new Error('WeChat merchant mismatch');
      const amount = record(data.amount);
      const common = {
        paymentNo: readId(data.out_trade_no, merchantNumber),
        transactionId: readId(data.transaction_id),
        total: cents(amount.total),
      };
      if (outer.event_type === 'TRANSACTION.SUCCESS' && encrypted.original_type === 'transaction') {
        if (
          data.appid !== this.settings.appId ||
          data.trade_state !== 'SUCCESS' ||
          amount.currency !== currency ||
          typeof data.success_time !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/.test(data.success_time)
        )
          throw new Error('Invalid WeChat payment event');
        const paidAt = new Date(data.success_time);
        if (!Number.isFinite(+paidAt) || +paidAt > this.now() + requestLifetime * 1000)
          throw new Error('Invalid WeChat payment time');
        return { kind: 'payment', ...common, paidAt };
      }

      const statuses = new Map<string, 'SUCCESS' | 'CLOSED' | 'ABNORMAL'>([
        ['REFUND.SUCCESS', 'SUCCESS'],
        ['REFUND.CLOSED', 'CLOSED'],
        ['REFUND.ABNORMAL', 'ABNORMAL'],
      ]);
      const expected =
        typeof outer.event_type === 'string' ? statuses.get(outer.event_type) : undefined;
      if (
        encrypted.original_type !== 'refund' ||
        !expected ||
        data.refund_status !== expected ||
        (amount.currency !== undefined && amount.currency !== currency)
      )
        throw new Error('Invalid WeChat refund event');
      const refund = cents(amount.refund);
      if (refund > common.total) throw new Error('Invalid WeChat refund amount');
      return {
        kind: 'refund',
        ...common,
        refund,
        refundNo: readId(data.out_refund_no),
        refundId: readId(data.refund_id),
        state: expected === 'SUCCESS' ? 'succeeded' : 'failed',
      };
    } catch {
      throw new ApiError(40101, '微信支付回调无效');
    }
  }

  async submitRefund(input: WechatRefund) {
    if (input.refund > input.total) throw new Error('Invalid WeChat refund amount');
    const body = {
      out_trade_no: readId(input.paymentNo, merchantNumber),
      out_refund_no: readId(input.refundNo),
      notify_url: this.settings.notifyUrl,
      amount: { refund: integerCents(input.refund), total: integerCents(input.total), currency },
    };
    return this.refundResult(input, await this.json('POST', '/v3/refund/domestic/refunds', body));
  }

  async queryRefund(input: WechatRefund) {
    const path = `/v3/refund/domestic/refunds/${readId(input.refundNo)}`;
    return this.refundResult(input, await this.json('GET', path));
  }

  private refundResult(input: WechatRefund, untrusted: unknown) {
    const data = record(untrusted);
    const amount = record(data.amount);
    if (
      data.out_trade_no !== input.paymentNo ||
      data.out_refund_no !== input.refundNo ||
      cents(amount.total) !== input.total ||
      cents(amount.refund) !== input.refund ||
      amount.currency !== currency
    )
      throw new Error('Wechat refund result mismatch');
    const refundId = readId(data.refund_id);
    switch (data.status) {
      case 'SUCCESS':
        return { state: 'succeeded' as const, refundId };
      case 'PROCESSING':
        return { state: 'processing' as const, refundId };
      case 'CLOSED':
      case 'ABNORMAL':
        return { state: 'failed' as const, refundId };
      default:
        throw new Error('Unrecognized WeChat refund state');
    }
  }

  async submitSplit(input: WechatSplit) {
    const result = await this.json<ProviderSplit>('POST', '/v3/profitsharing/orders', {
      appid: this.settings.appId,
      transaction_id: readId(input.transactionId),
      out_order_no: readId(input.splitNo),
      receivers: [
        {
          type: input.receiverType,
          account: readId(input.receiver, /^[A-Za-z0-9_-]{1,128}$/),
          amount: integerCents(input.income),
          description: '技能服务费',
        },
      ],
      unfreeze_unsplit: false,
    });
    return this.splitResult(input, result);
  }

  async querySplit(input: WechatSplit) {
    const path = this.splitPath(input.splitNo, input.transactionId);
    return this.splitResult(input, await this.json('GET', path));
  }

  async unfreeze(transactionId: string, operationNo: string) {
    const result = await this.json<ProviderSplit>('POST', '/v3/profitsharing/orders/unfreeze', {
      transaction_id: readId(transactionId),
      out_order_no: readId(operationNo),
      description: '结算完成解冻',
    });
    return this.unfreezeResult(transactionId, operationNo, result);
  }

  async queryUnfreeze(transactionId: string, operationNo: string) {
    const result = await this.json<ProviderSplit>(
      'GET',
      this.splitPath(operationNo, transactionId),
    );
    return this.unfreezeResult(transactionId, operationNo, result);
  }

  private splitPath(operationNo: string, transactionId: string) {
    return `/v3/profitsharing/orders/${readId(operationNo)}?transaction_id=${readId(transactionId)}`;
  }

  private unfreezeResult(transaction: string, operation: string, result: ProviderSplit) {
    if (result.transaction_id !== transaction || result.out_order_no !== operation)
      throw new Error('Wechat unfreeze result mismatch');
    if (result.state !== 'PROCESSING' && result.state !== 'FINISHED')
      throw new Error('Unexpected WeChat unfreeze state');
    return {
      state: result.state === 'FINISHED' ? ('succeeded' as const) : ('processing' as const),
      splitId: readId(result.order_id),
    };
  }

  private splitResult(input: WechatSplit, result: ProviderSplit) {
    if (
      result.transaction_id !== input.transactionId ||
      result.out_order_no !== input.splitNo ||
      !Array.isArray(result.receivers) ||
      result.receivers.length !== 1
    )
      throw new Error('WeChat split result mismatch');
    const [receiver] = result.receivers;
    if (
      receiver?.account !== input.receiver ||
      receiver.type !== input.receiverType ||
      cents(receiver.amount) !== input.income
    )
      throw new Error('WeChat split recipient mismatch');
    const splitId = readId(result.order_id);
    if (result.state === 'PROCESSING') return { state: 'processing' as const, splitId };
    if (
      result.state !== 'FINISHED' ||
      (receiver.result !== 'SUCCESS' && receiver.result !== 'CLOSED')
    )
      throw new Error('Unexpected WeChat split state');
    return {
      state: receiver.result === 'SUCCESS' ? ('succeeded' as const) : ('failed' as const),
      splitId,
    };
  }

  async tradeBill(date: string) {
    if (!billPattern.test(date)) throw new Error('Invalid bill date');
    const info = await this.json<BillDescriptor>(
      'GET',
      `/v3/bill/tradebill?bill_date=${date}&bill_type=ALL`,
    );
    return this.downloadBill(info);
  }

  async splitBill(date: string) {
    if (!billPattern.test(date)) throw new Error('Invalid bill date');
    const info = await this.json<BillDescriptor>(
      'GET',
      `/v3/profitsharing/bills?bill_date=${date}`,
    );
    return this.downloadBill(info);
  }

  private async downloadBill(info: BillDescriptor) {
    const url = typeof info.download_url === 'string' && URL.parse(info.download_url);
    if (
      !url ||
      url.origin !== host ||
      url.username ||
      url.password ||
      url.hash ||
      url.pathname !== '/v3/billdownload/file' ||
      info.hash_type !== 'SHA1' ||
      !/^[a-f0-9]{40}$/i.test(info.hash_value ?? '')
    )
      throw new Error('Invalid WeChat bill link');
    const result = await this.request('GET', url.pathname + url.search, undefined, maxBillBytes);
    if (
      !result.ok ||
      createHash('sha1').update(result.bytes).digest('hex') !== info.hash_value?.toLowerCase()
    )
      throw new Error('WeChat bill integrity check failed');
    return result.bytes;
  }

  private async json<T>(method: 'GET' | 'POST', path: string, input?: object): Promise<T> {
    const result = await this.request(method, path, input);
    this.checkSignature(result.bytes, result.headers);
    const data = record(JSON.parse(result.bytes.toString('utf8')));
    if (!result.ok) {
      const missing =
        result.status === 404 &&
        ['ORDER_NOT_EXIST', 'RESOURCE_NOT_EXISTS', 'RESOURCE_NOT_EXIST'].includes(
          String(data.code),
        );
      throw new WechatRequestError(missing ? 'resource_missing' : 'provider_failure');
    }
    return data as T;
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    input?: object,
    maxBytes = 1024 * 1024,
  ) {
    const body = input ? JSON.stringify(input) : '';
    const nonce = this.nonce();
    const timestamp = this.seconds();
    const signature = this.sign([method, path, timestamp, nonce, body, ''].join('\n'));
    const authorization = `WECHATPAY2-SHA256-RSA2048 mchid="${this.settings.merchantId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${this.settings.merchantSerial}",signature="${signature}"`;
    const response = await this.transport(host + path, {
      method,
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: input ? body : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(maxBytes === maxBillBytes ? 30000 : 8000),
    });
    const chunks: Buffer[] = [];
    let received = 0;
    const reader = response.body?.getReader();
    if (reader) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.length;
          if (received > maxBytes) {
            await reader.cancel();
            throw new Error('WeChat response exceeds limit');
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      headers: response.headers,
      bytes: Buffer.concat(chunks, received),
    };
  }

  private checkSignature(bytes: Buffer, headers: Headers) {
    const timestamp = signedValue(headers.get('wechatpay-timestamp'), /^\d{10}$/);
    const nonce = signedValue(headers.get('wechatpay-nonce'), /^[A-Za-z0-9_-]{1,64}$/);
    const signature = signedValue(headers.get('wechatpay-signature'), /^[A-Za-z0-9+/]+={0,2}$/);
    const serial = signedValue(headers.get('wechatpay-serial'), /^[A-Za-z0-9_]{8,128}$/);
    const platformKey = this.platformKeys.get(serial);
    if (
      !platformKey ||
      Math.abs(this.seconds() - Number(timestamp)) > requestLifetime ||
      !verify(
        'RSA-SHA256',
        Buffer.concat([Buffer.from(`${timestamp}\n${nonce}\n`), bytes, Buffer.from('\n')]),
        platformKey,
        Buffer.from(signature, 'base64'),
      )
    )
      throw new Error('Invalid WeChat signature');
  }

  private sign(text: string) {
    return sign('RSA-SHA256', Buffer.from(text), this.merchantKey).toString('base64');
  }

  private seconds() {
    return Math.floor(this.now() / 1000);
  }
  private nonce() {
    return randomBytes(16).toString('hex');
  }
}
