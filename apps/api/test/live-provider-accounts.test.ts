import { generateKeyPairSync, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  Environment,
  InAppOwnershipType,
  NotificationTypeV2,
  Type,
} from '@apple/app-store-server-library';
import { describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { AlipayPay, yuanToCents } = load(
  '../dist/providers/alipay-pay.js',
) as typeof import('../src/providers/alipay-pay');
const { AppStoreIap, appleAccountToken } = load(
  '../dist/providers/apple-iap.js',
) as typeof import('../src/providers/apple-iap');
const { LiveOAuthProvider } = load(
  '../dist/providers/oauth-live.js',
) as typeof import('../src/providers/oauth-live');
const { compareStatement } = load(
  '../dist/modules/home/channel-reconciliation.js',
) as typeof import('../src/modules/home/channel-reconciliation');

describe('Alipay app payment', () => {
  it('signs trade.app.pay in yuan and authenticates the merchant notification', () => {
    // https://s.apifox.cn/apidoc/docs-site/3618910/doc-3271236
    const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const alipay = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const appId = '2014072300007148';
    const sellerId = '2088111111111111';
    const gateway = new AlipayPay({
      appId,
      sellerId,
      privateKey: merchant.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      platformKey: alipay.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
      notifyUrl: 'https://api.example.invalid/api/v1/payments/alipay/notify',
      sandbox: true,
    });
    const response = gateway.appPayment({
      paymentNo: 'p_order',
      amount: 1999n,
      expiresAt: new Date('2026-01-01T00:08:00Z'),
    });
    const query = new URLSearchParams(response.order_string);
    expect(JSON.parse(query.get('biz_content')!)).toMatchObject({
      total_amount: '19.99',
      extend_params: { royalty_freeze: 'true' },
      time_expire: '2026-01-01 08:08:00',
    });
    const form = {
      app_id: appId,
      seller_id: sellerId,
      trade_no: '2014112611001004680073956707',
      out_trade_no: 'p_order',
      trade_status: 'TRADE_SUCCESS',
      total_amount: '19.99',
      gmt_payment: '2026-01-01 08:05:21',
    };
    const signed = Object.entries(form)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
    const params = new URLSearchParams({
      ...form,
      sign_type: 'RSA2',
      sign: sign('RSA-SHA256', Buffer.from(signed), alipay.privateKey).toString('base64'),
    });
    expect(gateway.decodeNotice(Buffer.from(params.toString()))).toMatchObject({
      kind: 'payment',
      total: 1999n,
      paidAt: new Date('2026-01-01T00:05:21Z'),
    });
    params.set('total_amount', '0.20');
    expect(() => gateway.decodeNotice(Buffer.from(params.toString()))).toThrow('支付宝回调无效');
    expect(yuanToCents('0.09')).toBe(9n);
    expect(() => yuanToCents('0.009')).toThrow('Invalid Alipay amount');
  });
});

describe('Apple in-app purchases', () => {
  it('requires a signed transaction account match and detects a verified refund notice', async () => {
    // https://developer.apple.com/documentation/appstoreserverapi/jwstransactiondecodedpayload
    const tx = {
      transactionId: '20000009',
      originalTransactionId: '20000009',
      environment: Environment.SANDBOX,
      appAccountToken: appleAccountToken('42'),
      productId: 'com.skillplatform.coin.60',
      type: Type.CONSUMABLE,
      inAppOwnershipType: InAppOwnershipType.PURCHASED,
      quantity: 1,
      purchaseDate: Date.now(),
    };
    const gateway = new AppStoreIap({
      environment: Environment.SANDBOX,
      verifier: {
        verifyAndDecodeTransaction: vi.fn(async () => tx),
        verifyAndDecodeNotification: vi.fn(async () => ({
          notificationType: NotificationTypeV2.REFUND,
          data: { signedTransactionInfo: 'fixture-transaction' },
        })),
      },
      api: {
        getTransactionInfo: vi.fn(async () => ({ signedTransactionInfo: 'fixture' })),
        getNotificationHistory: vi.fn(async () => ({ hasMore: false })),
      },
    });
    expect(await gateway.verify(tx.transactionId, '42')).toMatchObject({
      transactionId: tx.transactionId,
      refunded: false,
    });
    await expect(gateway.verify(tx.transactionId, '43')).rejects.toThrow('Apple 交易无法验证');
    expect(await gateway.notice('fixture')).toEqual({
      transactionId: tx.transactionId,
      refund: true,
    });
  });
});

describe('OAuth', () => {
  it('returns the WeChat unionid and verifies Apple audience, signature and nonce', async () => {
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const timestamp = 1764658800;
    const nonce = 'a'.repeat(64);
    const publicKey = {
      ...key.publicKey.export({ format: 'jwk' }),
      kid: 'test-kid',
      alg: 'RS256',
      use: 'sig',
    };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          access_token: 'test-access',
          openid: 'test-openid',
          unionid: 'test-unionid',
        }),
      )
      .mockResolvedValueOnce(Response.json({ keys: [publicKey] }));
    const provider = new LiveOAuthProvider(
      {
        wechatAppId: 'wx-test',
        wechatSecret: 'fixture-secret',
        appleAudience: ['com.example.app'],
      },
      transport,
      () => timestamp * 1000,
    );
    expect(await provider.identify('wechat', 'single-use-code')).toBe('test-unionid');
    const make = (aud: string) => {
      const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-kid' })).toString(
        'base64url',
      );
      const p = Buffer.from(
        JSON.stringify({
          iss: 'https://appleid.apple.com',
          aud,
          sub: '000111.222333.a',
          nonce,
          iat: timestamp,
          exp: timestamp + 120,
        }),
      ).toString('base64url');
      const s = sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key.privateKey).toString('base64url');
      return `${h}.${p}.${s}`;
    };
    await expect(provider.identify('apple', make('com.example.app'), nonce)).resolves.toBe(
      '000111.222333.a',
    );
    await expect(
      provider.identify('apple', make('com.example.app'), 'b'.repeat(64)),
    ).rejects.toThrow('第三方登录凭证无效');
    await expect(provider.identify('apple', make('com.other.app'), nonce)).rejects.toThrow(
      '第三方登录凭证无效',
    );
  });
});

it('reports settlement amount mismatches and movements missing on either side', () => {
  const payment = { kind: 'payment' as const, reference: 'p_1' };
  const refund = { kind: 'refund' as const, reference: 'r_1' };
  expect(
    compareStatement(
      [
        { ...payment, amount: 1999n },
        { ...refund, amount: 300n },
      ],
      [
        { ...payment, amount: 1990n },
        { ...refund, reference: 'r_2', amount: 400n },
      ],
    ),
  ).toEqual([
    { ...payment, reason: 'mismatch', local_value: '1999', provider_value: '1990' },
    { ...refund, reference: 'r_2', reason: 'missing_locally', provider_value: '400' },
    { ...refund, reason: 'missing_on_statement', local_value: '300' },
  ]);
});
