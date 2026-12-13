import { randomBytes } from 'node:crypto';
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
type Business = { type: 'order' | 'demand' | 'digital'; id: string };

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
    expiresAt?: Date,
    snapshot?: Pick<
      Payment,
      'digital_product' | 'digital_coins' | 'digital_days' | 'digital_level'
    >,
  ) {
    return tx
      .insertInto('payments')
      .values({
        payment_no: `p_${randomBytes(15).toString('hex')}`,
        expires_at: expiresAt,
        channel_mode:
          channel === 'balance' ? 'internal' : this.gateway.provider.mock ? 'mock' : 'live',
        user_id: userId,
        biz_type: business.type,
        biz_id: business.id,
        channel,
        amount,
        profit_sharing: channel !== 'balance' && business.type !== 'digital',
        ...snapshot,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async present(payment: Payment) {
    if (
      payment.channel !== 'balance' &&
      payment.channel_mode !== (this.gateway.provider.mock ? 'mock' : 'live')
    )
      throw new ApiError(40901, '支付记录属于其他支付环境');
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
    late = false,
  ) {
    if (
      payment.status !== 'created' &&
      !(late && payment.status === 'closed' && payment.channel_mode === 'live')
    )
      throw new ApiError(40901, '支付状态已变化');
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
        .where('status', '=', payment.status)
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
    if (amount <= 0n) return true;
    if (payment.status !== 'succeeded' || amount > BigInt(payment.amount))
      throw new ApiError(40901, '退款金额无效');
    const refundNo = `r_${business.type}_${business.id}`;
    const repeated = await tx
      .selectFrom('refunds')
      .select(['amount', 'status'])
      .where('refund_no', '=', refundNo)
      .executeTakeFirst();
    if (repeated && BigInt(repeated.amount) !== amount) throw new ApiError(40901, '退款金额无效');
    if (repeated?.status === 'succeeded') return true;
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
    if (payment.channel_mode === 'live') {
      await tx
        .insertInto('external_payment_operations')
        .values({
          operation_no: refundNo,
          payment_id: payment.id,
          kind: 'refund',
          order_id: business.type === 'order' ? business.id : null,
          refund_no: refundNo,
        })
        .onConflict((conflict) => conflict.column('operation_no').doNothing())
        .execute();
      return false;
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
    return true;
  }

  checkSplitLimit(channel: PaymentChannel, amount: bigint, platformRate: bigint) {
    if (channel === 'balance' || this.gateway.provider.mock || amount <= 0n) return;
    const key = channel === 'wechat' ? 'WECHAT_PAY_MAX_SPLIT_BPS' : 'ALIPAY_MAX_SPLIT_BPS';
    const configured = process.env[key] ?? '';
    if (!/^[1-9]\d{0,4}$/.test(configured) || BigInt(configured) > 10000n)
      throw new ApiError(50000, '支付渠道分账配置无效');
    const income = amount - (amount * platformRate) / 10000n;
    if (income * 10000n > amount * BigInt(configured))
      throw new ApiError(40901, '订单金额暂不支持该支付渠道的分账');
  }

  async recipient(tx: Transaction<DB>, channel: PaymentChannel, userId: string) {
    if (channel === 'balance' || this.gateway.provider.mock) return undefined;
    const record = await tx
      .selectFrom('merchant_recipients')
      .select(['account_type', 'account_enc'])
      .where('channel', '=', channel)
      .where('user_id', '=', userId)
      .where('enabled', '=', true)
      .executeTakeFirst();
    if (!record) throw new ApiError(40901, '达人尚未开通此渠道收款');
    return record;
  }

  external(payment: Payment): GatewayPayment {
    if (payment.channel !== 'alipay' && payment.channel !== 'wechat')
      throw new ApiError(40901, '支付渠道无效');
    return {
      paymentId: payment.id,
      sharing: payment.profit_sharing,
      paymentNo: payment.payment_no,
      channel: payment.channel,
      amount: BigInt(payment.amount),
      expiresAt: payment.expires_at ?? undefined,
    };
  }
}

@Module({
  imports: [LedgerModule, ProvidersModule],
  providers: [PaymentRecords],
  exports: [PaymentRecords],
})
export class PaymentRecordsModule {}
