import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/http';
import { providerMode } from './account.providers';

export type PaymentChannel = 'balance' | 'wechat' | 'alipay';
type ExternalChannel = Exclude<PaymentChannel, 'balance'>;
export type GatewayPayment = {
  paymentId: string;
  paymentNo: string;
  channel: ExternalChannel;
  amount: bigint;
};
export type GatewayRefund = GatewayPayment & { refundNo: string; refundAmount: bigint };
export type GatewaySplit = GatewayPayment & {
  orderId: string;
  expertId: string;
  expertIncome: bigint;
  platformFee: bigint;
};
export type GatewayNotice = { payment_no: string; trade_no: string };

export interface PaymentProvider {
  readonly mock: boolean;
  create(payment: GatewayPayment): Promise<Record<string, string>>;
  verifyNotification(channel: ExternalChannel, raw: Buffer, signature: string): Promise<void>;
  refund(payment: GatewayRefund): Promise<string>;
  split(payment: GatewaySplit): Promise<void>;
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

  async split() {}
}

class RealPaymentProvider implements PaymentProvider {
  readonly mock = false;

  async create(): Promise<Record<string, string>> {
    throw new ApiError(50000, '支付服务未配置');
  }

  async verifyNotification(): Promise<void> {
    throw new ApiError(50000, '支付服务未配置');
  }

  async refund(): Promise<string> {
    throw new ApiError(50000, '支付退款服务未配置');
  }

  async split(): Promise<void> {
    throw new ApiError(50000, '支付分账服务未配置');
  }
}

@Injectable()
export class PaymentGateway {
  readonly provider: PaymentProvider =
    providerMode('PAYMENT_PROVIDER', 'real') === 'mock'
      ? new MockPaymentProvider()
      : new RealPaymentProvider();
}
