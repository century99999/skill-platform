import {
  createCipheriv,
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { WechatPay } = load(
  '../dist/providers/wechat-pay.js',
) as typeof import('../src/providers/wechat-pay');

const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
const timestamp = 1764658800;
const appId = 'wx1234567890abcdef';
const merchantId = '1900000001';
const serial = 'PUB_KEY_ID_fixture';
const merchantSerial = 'AA11BB22CC33';
const apiV3Key = randomBytes(16).toString('hex');
const paymentNo = 'p_1234567890abcdef';
const tradeNo = '1217752501201407033233368018';
const refundNo = 'r_order_1';

function headers(body: string, epoch = timestamp) {
  const nonce = 'noticenonce';
  return new Headers({
    'Wechatpay-Timestamp': String(epoch),
    'Wechatpay-Nonce': nonce,
    'Wechatpay-Serial': serial,
    'Wechatpay-Signature': sign(
      'RSA-SHA256',
      Buffer.from(`${epoch}\n${nonce}\n${body}\n`),
      platform.privateKey,
    ).toString('base64'),
  });
}

function api(transport: typeof fetch = vi.fn<typeof fetch>()) {
  return new WechatPay(
    {
      appId,
      merchantId,
      merchantSerial,
      merchantPrivateKey: merchant.privateKey,
      platformKeys: { [serial]: platform.publicKey },
      apiV3Key,
      notifyUrl: 'https://merchant.example.invalid/api/v1/payments/wechat/notify',
    },
    transport,
    () => timestamp * 1000,
  );
}

function notice(type: 'transaction' | 'refund', data: object) {
  const nonce = '123456789012';
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(apiV3Key), Buffer.from(nonce));
  cipher.setAAD(Buffer.from(type));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(data)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const outer = JSON.stringify({
    id: 'notice-1234',
    resource_type: 'encrypt-resource',
    event_type: type === 'transaction' ? 'TRANSACTION.SUCCESS' : 'REFUND.SUCCESS',
    resource: {
      algorithm: 'AEAD_AES_256_GCM',
      original_type: type,
      nonce,
      associated_data: type,
      ciphertext: encrypted.toString('base64'),
    },
  });
  return { raw: Buffer.from(outer), signature: headers(outer) };
}

function response(data: object, status = 200) {
  const json = JSON.stringify(data);
  return new Response(json, { status, headers: headers(json) });
}

describe('WeChat Pay v3 wire protocol', () => {
  it('signs App payment with freezing enabled and returns verified launch parameters', async () => {
    // https://pay.wechatpay.cn/doc/v3/merchant/4013070347
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ prepay_id: 'wx201410272009395522657a690389285100' }));
    const expiresAt = new Date((timestamp + 900) * 1000);
    const result = await api(transport).appPayment({ paymentNo, amount: 1999n, expiresAt });
    const [url, request] = transport.mock.calls[0]!;
    expect(url).toBe('https://api.mch.weixin.qq.com/v3/pay/transactions/app');
    expect(JSON.parse(String(request?.body))).toMatchObject({
      out_trade_no: paymentNo,
      settle_info: { profit_sharing: true },
      amount: { total: 1999, currency: 'CNY' },
    });
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(`${appId}\n${result.timestamp}\n${result.noncestr}\n${result.prepayid}\n`),
        merchant.publicKey,
        Buffer.from(result.sign, 'base64'),
      ),
    ).toBe(true);
    const authorization = new Headers(request?.headers).get('Authorization')!;
    const nonce = /nonce_str="([^"]+)"/.exec(authorization)![1];
    const signature = /signature="([^"]+)"/.exec(authorization)![1];
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(
          `POST\n/v3/pay/transactions/app\n${timestamp}\n${nonce}\n${String(request?.body)}\n`,
        ),
        merchant.publicKey,
        Buffer.from(signature, 'base64'),
      ),
    ).toBe(true);
  });

  it('authenticates original bytes before decrypting payment and refund callbacks', () => {
    const paidAt = '2025-12-02T00:00:00+08:00';
    const payment = notice('transaction', {
      appid: appId,
      mchid: merchantId,
      out_trade_no: paymentNo,
      transaction_id: tradeNo,
      trade_state: 'SUCCESS',
      success_time: paidAt,
      amount: { total: 1999, currency: 'CNY' },
    });
    expect(api().decodeNotice(payment.raw, payment.signature)).toEqual({
      kind: 'payment',
      paymentNo,
      transactionId: tradeNo,
      total: 1999n,
      paidAt: new Date(paidAt),
    });
    expect(() =>
      api().decodeNotice(Buffer.concat([payment.raw, Buffer.from(' ')]), payment.signature),
    ).toThrow('微信支付回调无效');
    expect(() =>
      api().decodeNotice(payment.raw, headers(payment.raw.toString(), timestamp - 301)),
    ).toThrow('微信支付回调无效');

    const refund = notice('refund', {
      mchid: merchantId,
      out_trade_no: paymentNo,
      transaction_id: tradeNo,
      out_refund_no: refundNo,
      refund_id: '5000001040201901070833257885',
      refund_status: 'SUCCESS',
      amount: { total: 1999, refund: 500 },
    });
    expect(api().decodeNotice(refund.raw, refund.signature)).toMatchObject({
      kind: 'refund',
      paymentNo,
      refundNo,
      total: 1999n,
      refund: 500n,
      state: 'succeeded',
    });
    const corrupted = JSON.parse(refund.raw.toString()) as {
      resource: { associated_data: string };
    };
    corrupted.resource.associated_data = 'modified';
    const data = JSON.stringify(corrupted);
    expect(() => api().decodeNotice(Buffer.from(data), headers(data))).toThrow('微信支付回调无效');
  });

  it('keeps PROCESSING distinct from a confirmed refund or split', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response({
          refund_id: '5000001040201901070833257885',
          out_refund_no: refundNo,
          out_trade_no: paymentNo,
          status: 'PROCESSING',
          amount: { refund: 500, total: 1999, currency: 'CNY' },
        }),
      )
      .mockResolvedValueOnce(
        response({
          transaction_id: tradeNo,
          out_order_no: 's_order_1',
          order_id: '3008450740201411110007820472',
          state: 'FINISHED',
          receivers: [
            { account: '1900010001', type: 'MERCHANT_ID', amount: 1199, result: 'SUCCESS' },
          ],
        }),
      );
    const gateway = api(transport);
    await expect(
      gateway.submitRefund({ paymentNo, refundNo, total: 1999n, refund: 500n }),
    ).resolves.toMatchObject({ state: 'processing' });
    await expect(
      gateway.submitSplit({
        transactionId: tradeNo,
        splitNo: 's_order_1',
        receiver: '1900010001',
        receiverType: 'MERCHANT_ID',
        income: 1199n,
      }),
    ).resolves.toMatchObject({ state: 'succeeded' });
    expect(JSON.parse(String(transport.mock.calls[1]?.[1]?.body))).toMatchObject({
      unfreeze_unsplit: false,
    });
  });

  it('downloads only the signed bill URL with matching hash', async () => {
    const bill = 'fixture trade statement';
    const hash = createHash('sha1').update(bill).digest('hex');
    const descriptor = {
      download_url: 'https://api.mch.weixin.qq.com/v3/billdownload/file?token=fixture',
      hash_type: 'SHA1',
      hash_value: hash,
    };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(descriptor))
      .mockResolvedValueOnce(new Response(bill))
      .mockResolvedValueOnce(
        response({
          ...descriptor,
          download_url: 'https://other.example.invalid/v3/billdownload/file?token=fixture',
        }),
      )
      .mockResolvedValueOnce(response(descriptor))
      .mockResolvedValueOnce(new Response('changed bill'));
    const gateway = api(transport);
    expect((await gateway.tradeBill('2025-12-01')).toString()).toBe(bill);
    await expect(gateway.tradeBill('2025-12-01')).rejects.toThrow('Invalid WeChat bill link');
    await expect(gateway.tradeBill('2025-12-01')).rejects.toThrow('integrity check failed');
    expect(transport).toHaveBeenCalledTimes(5);
  });
});
