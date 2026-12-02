import { randomUUID } from 'node:crypto';
import { Injectable, Module } from '@nestjs/common';
import type { Selectable, Transaction } from 'kysely';
import type { DB, Payments } from '../../common/database.generated';
import { ApiError } from '../../common/http';
import { LedgerModule, LedgerService } from '../../common/ledger';
import { centsForResponse } from '../../common/money';
import {
  PaymentGateway,
  type GatewayPayment,
  type PaymentChannel,
} from '../../providers/payment.provider';
import { ProvidersModule } from '../../providers/providers.module';

export type Payment = Selectable<Payments>;
type Business = { type: 'order' | 'demand'; id: string };

@Injectable()
export class PaymentRecords {
  constructor(
    private readonly ledger: LedgerService,
    private readonly gateway: PaymentGateway,
  ) {}

  create(
    tx: Transaction<DB>,
    business: Business,
    userId: string,
    channel: PaymentChannel,
    amount: string,
  ) {
    return tx
      .insertInto('payments')
      .values({
        payment_no: `p_${randomUUID().replaceAll('-', '')}`,
        user_id: userId,
        biz_type: business.type,
        biz_id: business.id,
        channel,
        amount,
        profit_sharing: channel !== 'balance',
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async present(payment: Payment) {
    return {
      payment_id: payment.id,
      payment_no: payment.payment_no,
      channel: payment.channel,
      amount: centsForResponse(payment.amount),
      status: payment.status,
      pay_params:
        payment.channel === 'balance'
          ? null
          : await this.gateway.provider.create(this.external(payment)),
    };
  }

  async succeed(
    tx: Transaction<DB>,
    payment: Payment,
    business: Business,
    tradeNo: string,
    now: Date,
  ) {
    if (payment.status !== 'created') throw new ApiError(40901, '支付状态已变化');
    if (payment.channel === 'balance' && BigInt(payment.amount) > 0n) {
      await this.ledger.post(tx, {
        userId: payment.user_id,
        account: 'balance',
        change: -BigInt(payment.amount),
        purpose: 'pay_with_balance',
        bizType: business.type,
        bizId: business.id,
      });
    }
    try {
      const saved = await tx
        .updateTable('payments')
        .set({ status: 'succeeded', paid_at: now, channel_trade_no: tradeNo })
        .where('id', '=', payment.id)
        .where('status', '=', 'created')
        .returningAll()
        .executeTakeFirst();
      if (!saved) throw new ApiError(40901, '支付状态已变化');
      return saved;
    } catch (error) {
      if ((error as { constraint?: string }).constraint === 'uq_payments_channel_trade') {
        throw new ApiError(40901, '支付流水已用于其他交易');
      }
      throw error;
    }
  }

  async closeCreated(tx: Transaction<DB>, business: Business) {
    await tx
      .updateTable('payments')
      .set({ status: 'closed' })
      .where('biz_type', '=', business.type)
      .where('biz_id', '=', business.id)
      .where('status', '=', 'created')
      .execute();
  }

  async refund(
    tx: Transaction<DB>,
    payment: Payment,
    business: Business,
    amount: bigint,
    reason?: string,
  ) {
    if (amount <= 0n) return;
    if (payment.status !== 'succeeded' || amount > BigInt(payment.amount))
      throw new ApiError(40901, '退款金额无效');
    const refundNo = `r_${business.type}_${business.id}`;
    const repeated = await tx
      .selectFrom('refunds')
      .select(['amount', 'status'])
      .where('refund_no', '=', refundNo)
      .executeTakeFirst();
    if (repeated && BigInt(repeated.amount) !== amount) throw new ApiError(40901, '退款金额无效');
    if (repeated?.status === 'succeeded') return;
    if (!repeated) {
      await tx
        .insertInto('refunds')
        .values({
          refund_no: refundNo,
          payment_id: payment.id,
          amount: amount.toString(),
          reason: reason ?? null,
        })
        .execute();
    }
    let externalNo: string | null = null;
    if (payment.channel === 'balance') {
      await this.ledger.post(tx, {
        userId: payment.user_id,
        account: 'balance',
        purpose: 'order_refund',
        bizType: business.type,
        bizId: business.id,
        change: amount,
      });
    } else {
      externalNo = await this.gateway.provider.refund({
        ...this.external(payment),
        refundNo,
        refundAmount: amount,
      });
    }
    await tx
      .updateTable('refunds')
      .set({ status: 'succeeded', channel_refund_no: externalNo })
      .where('refund_no', '=', refundNo)
      .execute();
  }

  external(payment: Payment): GatewayPayment {
    if (payment.channel !== 'alipay' && payment.channel !== 'wechat')
      throw new ApiError(40901, '支付渠道无效');
    return {
      paymentId: payment.id,
      paymentNo: payment.payment_no,
      channel: payment.channel,
      amount: BigInt(payment.amount),
    };
  }
}

@Module({
  imports: [LedgerModule, ProvidersModule],
  providers: [PaymentRecords],
  exports: [PaymentRecords],
})
export class PaymentRecordsModule {}
