import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { requiredEnv } from '../common/env';
import { AlipayPay } from './alipay-pay';
import { WechatPay } from './wechat-pay';
import { ApiError } from '../common/http';
import { providerMode } from './account.providers';

export type PaymentChannel = 'balance' | 'wechat' | 'alipay';
export type ExternalChannel = Exclude<PaymentChannel, 'balance'>;
export type GatewayPayment = {
  paymentId: string;
  sharing?: boolean;
  paymentNo: string;
  channel: ExternalChannel;
  amount: bigint;
  expiresAt?: Date;
};
export type GatewayRefund = GatewayPayment & { refundNo: string; refundAmount: bigint };
export type GatewayNotice = { payment_no: string; trade_no: string };

export interface PaymentProvider {
  readonly mock: boolean;
  readonly wechat?: WechatPay;
  readonly alipay?: AlipayPay;
  create(payment: GatewayPayment): Promise<Record<string, string>>;
  verifyNotification(channel: ExternalChannel, raw: Buffer, signature: string): Promise<void>;
  refund(payment: GatewayRefund): Promise<string>;
}

class MockPaymentProvider implements PaymentProvider {
  readonly mock = true;

  async create(payment: GatewayPayment) {
    return { mock: 'true', payment_no: payment.paymentNo, channel: payment.channel };
  }

  async verifyNotification(_channel: ExternalChannel, raw: Buffer, signature: string) {
    const secret = process.env.MOCK_PAYMENT_WEBHOOK_SECRET;
    if (!secret || !/^[a-f0-9]{64}$/i.test(secret) || !/^[a-f0-9]{64}$/i.test(signature)) {
      throw new ApiError(40101, '支付回调签名无效');
    }
    const expected = createHmac('sha256', Buffer.from(secret, 'hex')).update(raw).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
      throw new ApiError(40101, '支付回调签名无效');
    }
  }

  async refund(payment: GatewayRefund) {
    return `mock-${payment.refundNo}`;
  }
}

class RealPaymentProvider implements PaymentProvider {
  readonly mock = false;

  readonly wechat = new WechatPay({
    appId: requiredEnv('WECHAT_PAY_APP_ID'),
    merchantId: requiredEnv('WECHAT_PAY_MERCHANT_ID'),
    merchantSerial: requiredEnv('WECHAT_PAY_MERCHANT_SERIAL'),
    merchantPrivateKey: requiredEnv('WECHAT_PAY_PRIVATE_KEY'),
    platformKeys: JSON.parse(requiredEnv('WECHAT_PAY_PLATFORM_KEYS')) as Record<string, string>,
    apiV3Key: requiredEnv('WECHAT_PAY_API_V3_KEY'),
    notifyUrl: requiredEnv('WECHAT_PAY_NOTIFY_URL'),
  });

  readonly alipay = new AlipayPay({
    appId: requiredEnv('ALIPAY_APP_ID'),
    sellerId: requiredEnv('ALIPAY_SELLER_ID'),
    privateKey: requiredEnv('ALIPAY_PRIVATE_KEY'),
    platformKey: requiredEnv('ALIPAY_PLATFORM_PUBLIC_KEY'),
    notifyUrl: requiredEnv('ALIPAY_NOTIFY_URL'),
    sandbox: requiredEnv('ALIPAY_ENVIRONMENT') === 'sandbox',
  });

  async create(payment: GatewayPayment): Promise<Record<string, string>> {
    const expiresAt = payment.expiresAt;
    if (!expiresAt || +expiresAt <= Date.now()) throw new ApiError(40901, '付款已超过时限');
    try {
      return await (payment.channel === 'wechat' ? this.wechat : this.alipay).appPayment({
        paymentNo: payment.paymentNo,
        sharing: payment.sharing,
        amount: payment.amount,
        expiresAt,
      });
    } catch {
      throw new ApiError(50000, '暂时无法发起支付，请稍后重试');
    }
  }

  async verifyNotification(): Promise<void> {
    throw new ApiError(40101, '模拟支付回调不可用');
  }

  async refund(): Promise<string> {
    throw new ApiError(50000, '支付退款服务未配置');
  }
}

@Injectable()
export class PaymentGateway {
  readonly provider: PaymentProvider =
    providerMode('PAYMENT_PROVIDER', 'real') === 'mock'
      ? new MockPaymentProvider()
      : new RealPaymentProvider();
}
