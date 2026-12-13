import { AlipaySdk } from 'alipay-sdk';
import { ApiError } from '../common/http';

type Settings = {
  appId: string;
  sellerId: string;
  privateKey: string;
  platformKey: string;
  notifyUrl: string;
  sandbox: boolean;
};

type AlipaySdkMethods = Pick<AlipaySdk, 'sdkExecute' | 'exec' | 'checkNotifySignV2'>;

export type AlipayNotice =
  | { kind: 'payment'; paymentNo: string; transactionId: string; total: bigint; paidAt: Date }
  | {
      kind: 'refund_hint';
      paymentNo: string;
      transactionId: string;
      refundNo: string;
      total: bigint;
    }
  | { kind: 'ignored' };

export type AlipayRefund = {
  paymentNo: string;
  transactionId: string;
  refundNo: string;
  refund: bigint;
};
type AlipaySplit = { transactionId: string; splitNo: string; receiver: string; income: bigint };

const billDownloadHosts = new Set(['dwbillcenter.alipay.com', 'dwbillcenter.alipaydev.com']);
const maxBillBytes = 64 * 1024 * 1024;

export class AlipayGatewayError extends Error {
  constructor(readonly code: 'resource_missing' | 'provider_failure') {
    super('Alipay API request failed');
  }
}

export function yuanToCents(value: unknown) {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== 'string') throw new Error('Invalid Alipay amount');
  const match = /^(0|[1-9]\d{0,14})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new Error('Invalid Alipay amount');
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

function centsToYuan(amount: bigint) {
  if (amount <= 0n || amount > 99999999999999999n) throw new Error('Invalid Alipay amount');
  return `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;
}

function readId(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value))
    throw new Error('Invalid Alipay identifier');
  return value;
}

export class AlipayPay {
  private readonly sdk: AlipaySdkMethods;

  constructor(
    private readonly settings: Settings,
    sdk?: AlipaySdkMethods,
    private readonly transport: typeof fetch = fetch,
  ) {
    const notify = URL.parse(settings.notifyUrl);
    if (
      !/^\d{16}$/.test(settings.appId) ||
      !/^\d{16}$/.test(settings.sellerId) ||
      !notify ||
      notify.protocol !== 'https:' ||
      notify.username ||
      notify.password ||
      notify.search ||
      notify.hash
    )
      throw new Error('Invalid Alipay configuration');
    this.sdk =
      sdk ??
      new AlipaySdk({
        appId: settings.appId,
        privateKey: settings.privateKey,
        alipayPublicKey: settings.platformKey,
        keyType: settings.privateKey.includes('BEGIN RSA PRIVATE KEY') ? 'PKCS1' : 'PKCS8',
        signType: 'RSA2',
        camelcase: false,
        timeout: 8000,
        gateway: settings.sandbox
          ? 'https://openapi-sandbox.dl.alipaydev.com/gateway.do'
          : 'https://openapi.alipay.com/gateway.do',
      });
  }

  appPayment(input: { paymentNo: string; amount: bigint; expiresAt: Date; sharing?: boolean }) {
    const shanghai = new Date(+input.expiresAt + 8 * 3600000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ');
    const order = this.sdk.sdkExecute('alipay.trade.app.pay', {
      notifyUrl: this.settings.notifyUrl,
      bizContent: {
        outTradeNo: readId(input.paymentNo),
        totalAmount: centsToYuan(input.amount),
        productCode: 'QUICK_MSECURITY_PAY',
        subject: '技能服务订单',
        timeExpire: shanghai,
        ...(input.sharing === false ? {} : { extendParams: { royaltyFreeze: 'true' } }),
      },
    });
    return { order_string: order };
  }

  decodeNotice(raw: Buffer): AlipayNotice {
    try {
      const form = new URLSearchParams(raw.toString('utf8'));
      const fields = Object.create(null) as Record<string, string>;
      for (const [name, value] of form) {
        if (!/^[a-z_]{1,40}$/.test(name) || Object.hasOwn(fields, name))
          throw new Error('Invalid Alipay notification fields');
        fields[name] = value;
      }
      if (
        fields.sign_type !== 'RSA2' ||
        !fields.sign ||
        !this.sdk.checkNotifySignV2(fields) ||
        fields.app_id !== this.settings.appId ||
        fields.seller_id !== this.settings.sellerId
      )
        throw new Error('Invalid Alipay notification signature');
      if (
        !['TRADE_SUCCESS', 'TRADE_FINISHED', 'TRADE_CLOSED', 'WAIT_BUYER_PAY'].includes(
          fields.trade_status,
        )
      )
        throw new Error('Unexpected Alipay trade status');
      if (fields.trade_status === 'WAIT_BUYER_PAY') return { kind: 'ignored' };
      const paymentNo = readId(fields.out_trade_no);
      const transactionId = readId(fields.trade_no);
      const total = yuanToCents(fields.total_amount);
      if (total <= 0n) throw new Error('Invalid Alipay payment amount');
      if (fields.gmt_refund || (fields.refund_fee && yuanToCents(fields.refund_fee) > 0n)) {
        if (!fields.out_biz_no) return { kind: 'ignored' };
        return {
          kind: 'refund_hint',
          paymentNo,
          transactionId,
          refundNo: readId(fields.out_biz_no),
          total,
        };
      }
      if (fields.trade_status === 'TRADE_CLOSED') return { kind: 'ignored' };
      if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(fields.gmt_payment ?? ''))
        throw new Error('Invalid Alipay payment time');
      const paidAt = new Date(fields.gmt_payment.replace(' ', 'T') + '+08:00');
      if (!Number.isFinite(+paidAt)) throw new Error('Invalid Alipay payment time');
      return { kind: 'payment', paymentNo, transactionId, total, paidAt };
    } catch {
      throw new ApiError(40101, '支付宝回调无效');
    }
  }

  async submitRefund(input: AlipayRefund) {
    await this.execute('alipay.trade.refund', {
      tradeNo: readId(input.transactionId),
      outTradeNo: readId(input.paymentNo),
      refundAmount: centsToYuan(input.refund),
      outRequestNo: readId(input.refundNo),
    });
    // The refund query, rather than the request acknowledgement, records the final amount.
    return this.queryRefund(input);
  }

  async queryRefund(input: AlipayRefund) {
    const data = await this.execute('alipay.trade.fastpay.refund.query', {
      tradeNo: readId(input.transactionId),
      outTradeNo: readId(input.paymentNo),
      outRequestNo: readId(input.refundNo),
    });
    if (
      data.trade_no !== input.transactionId ||
      data.out_trade_no !== input.paymentNo ||
      data.out_request_no !== input.refundNo ||
      yuanToCents(data.refund_amount) !== input.refund
    )
      throw new Error('Alipay refund result mismatch');
    if (data.refund_status !== 'REFUND_SUCCESS')
      return { state: 'processing' as const, refundId: null };
    return { state: 'succeeded' as const, refundId: input.refundNo };
  }

  async submitSplit(input: AlipaySplit) {
    const confirmation = await this.execute('alipay.trade.order.settle', {
      tradeNo: readId(input.transactionId),
      outRequestNo: readId(input.splitNo),
      royaltyParameters: [
        {
          royaltyType: 'transfer',
          transInType: 'userId',
          transIn: readId(input.receiver),
          amount: centsToYuan(input.income),
          desc: '技能服务费',
        },
      ],
      extendParams: { royaltyFinish: 'true' },
    });
    return { state: 'processing' as const, splitId: readId(confirmation.settle_no) };
  }

  async querySplit(input: AlipaySplit) {
    const data = await this.execute('alipay.trade.order.settle.query', {
      tradeNo: readId(input.transactionId),
      outRequestNo: readId(input.splitNo),
    });
    if (data.trade_no !== input.transactionId || data.out_request_no !== input.splitNo)
      throw new Error('Alipay split result mismatch');
    const splitId = readId(data.settle_no);
    const details = data.royalty_detail_list;
    if (!Array.isArray(details) || details.length === 0) {
      return { state: 'processing' as const, splitId };
    }
    const transfers = (details as Array<Record<string, unknown>>).filter(
      (line) => line.operation_type === 'transfer',
    );
    if (
      transfers.length !== 1 ||
      transfers[0].trans_in !== input.receiver ||
      yuanToCents(transfers[0].amount) !== input.income
    )
      throw new Error('Alipay split recipient mismatch');
    const { state } = transfers[0];
    if (state === 'SUCCESS') return { state: 'succeeded' as const, splitId };
    if (state === 'FAIL') return { state: 'failed' as const, splitId };
    return { state: 'processing' as const, splitId };
  }

  async bill(date: string, type: 'trade' | 'signcustomer') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid bill date');
    const descriptor = await this.execute('alipay.data.dataservice.bill.downloadurl.query', {
      billDate: date,
      billType: type,
    });
    const url =
      typeof descriptor.bill_download_url === 'string' && URL.parse(descriptor.bill_download_url);
    if (
      !url ||
      url.protocol !== 'https:' ||
      !billDownloadHosts.has(url.host) ||
      url.username ||
      url.password ||
      url.hash
    )
      throw new Error('Invalid Alipay bill URL');
    const response = await this.transport(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    const reader = response.body?.getReader();
    if (!response.ok || !reader) throw new Error('Alipay bill unavailable');
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > maxBillBytes) {
          await reader.cancel();
          throw new Error('Alipay bill exceeds limit');
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, bytes);
  }

  private async execute(
    method: string,
    bizContent: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const data = await this.sdk.exec(method, { bizContent }, { validateSign: true });
    if (data.code !== '10000') {
      const missing =
        typeof data.sub_code === 'string' &&
        [
          'ACQ.TRADE_NOT_EXIST',
          'ACQ.REFUND_NOT_EXIST',
          'ACQ.ROYALTY_NOT_EXIST',
          'ACQ.SETTLE_NOT_EXIST',
          'ACQ.REFUND_NOT_FOUND',
        ].includes(data.sub_code);
      throw new AlipayGatewayError(missing ? 'resource_missing' : 'provider_failure');
    }
    return data;
  }
}
