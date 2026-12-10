import { Injectable, Module } from '@nestjs/common';
import type { Selectable } from 'kysely';
import { Database } from '../../common/database';
import type { ExternalPaymentOperations } from '../../common/database.generated';
import { decryptField } from '../../common/field-crypto';
import { LedgerModule, LedgerService } from '../../common/ledger';
import { AlipayGatewayError } from '../../providers/alipay-pay';
import { PaymentGateway } from '../../providers/payment.provider';
import { ProvidersModule } from '../../providers/providers.module';
import { WechatRequestError } from '../../providers/wechat-pay';
import { OrderStateMachine, OrderStateModule } from './orders/order-state';
import type { Payment } from './payment-records';

type Operation = Selectable<ExternalPaymentOperations>;
type Outcome =
  | { state: 'succeeded'; reference: string }
  | { state: 'processing'; reference?: string }
  | { state: 'manual'; reference?: string };

const retries = 10;

function missing(error: unknown) {
  return (
    (error instanceof WechatRequestError || error instanceof AlipayGatewayError) &&
    error.code === 'resource_missing'
  );
}

async function queryOrSubmit<T>(query: () => Promise<T>, submit: () => Promise<T>): Promise<T> {
  try {
    return await query();
  } catch (error) {
    if (!missing(error)) throw error;
    return submit();
  }
}

@Injectable()
export class ExternalFunds {
  constructor(
    private readonly db: Database,
    private readonly gateway: PaymentGateway,
    private readonly ledger: LedgerService,
    private readonly orderState: OrderStateMachine,
  ) {}

  active() {
    return !this.gateway.provider.mock;
  }

  async runDue(now = new Date()) {
    const operations = await this.db
      .selectFrom('external_payment_operations')
      .selectAll()
      .where('status', '=', 'pending')
      .where('next_attempt_at', '<=', now)
      .orderBy('next_attempt_at')
      .orderBy('operation_no')
      .limit(25)
      .execute();
    for (const row of operations) {
      let outcome: Outcome | undefined;
      try {
        const payment = await this.db
          .selectFrom('payments')
          .selectAll()
          .where('id', '=', row.payment_id)
          .executeTakeFirstOrThrow();
        if (
          payment.channel_mode !== 'live' ||
          payment.status !== 'succeeded' ||
          !payment.channel_trade_no
        ) {
          outcome = { state: 'manual' };
        } else {
          outcome =
            row.kind === 'refund'
              ? await this.refund(row, payment)
              : await this.split(row, payment);
        }
      } catch {
        outcome = { state: 'processing' };
      }
      if (!outcome) continue;
      if (outcome.state === 'succeeded') {
        await this.complete(row, outcome.reference);
      } else {
        const attempts = row.attempts + 1;
        const next = new Date(+now + Math.min(60000 * 2 ** Math.min(attempts - 1, 6), 3600000));
        await this.db
          .updateTable('external_payment_operations')
          .set({
            attempts,
            status: outcome.state === 'manual' || attempts >= retries ? 'manual' : 'pending',
            next_attempt_at: next,
            provider_ref: outcome.reference ?? row.provider_ref,
          })
          .where('operation_no', '=', row.operation_no)
          .where('status', '=', 'pending')
          .execute();
      }
    }
  }

  private async refund(row: Operation, payment: Payment): Promise<Outcome> {
    const refund = await this.db
      .selectFrom('refunds')
      .selectAll()
      .where('refund_no', '=', row.refund_no)
      .where('payment_id', '=', payment.id)
      .executeTakeFirstOrThrow();
    const transactionId = payment.channel_trade_no!;
    const total = BigInt(payment.amount);
    const amount = BigInt(refund.amount);
    if (amount <= 0n || amount > total) return { state: 'manual' };
    const provider = this.gateway.provider;
    if (payment.channel === 'wechat' && provider.wechat) {
      const notice = await this.db
        .selectFrom('external_refund_notices')
        .select('channel_refund_no')
        .where('payment_id', '=', payment.id)
        .where('refund_no', '=', refund.refund_no)
        .where('channel', '=', 'wechat')
        .where('channel_trade_no', '=', transactionId)
        .where('state', '=', 'succeeded')
        .where('amount', '=', refund.amount)
        .executeTakeFirst();
      if (notice?.channel_refund_no)
        return { state: 'succeeded', reference: notice.channel_refund_no };
      const input = {
        paymentNo: payment.payment_no,
        refundNo: refund.refund_no,
        total,
        refund: amount,
      };
      const wechat = provider.wechat;
      const result = await queryOrSubmit(
        () => wechat.queryRefund(input),
        () => wechat.submitRefund(input),
      );
      return {
        state: result.state === 'failed' ? 'manual' : result.state,
        reference: result.refundId,
      };
    }
    if (payment.channel === 'alipay' && provider.alipay) {
      const alipay = provider.alipay;
      const input = {
        paymentNo: payment.payment_no,
        refundNo: refund.refund_no,
        transactionId,
        refund: amount,
      };
      const result = await queryOrSubmit(
        () => alipay.queryRefund(input),
        () => alipay.submitRefund(input),
      );
      return result.state === 'succeeded'
        ? { state: 'succeeded', reference: result.refundId }
        : { state: 'processing' };
    }
    return { state: 'manual' };
  }

  private async split(row: Operation, payment: Payment): Promise<Outcome | undefined> {
    const refunds = await this.db
      .selectFrom('refunds')
      .select(['status', 'amount'])
      .where('payment_id', '=', payment.id)
      .execute();
    if (refunds.some((refund) => refund.status !== 'succeeded')) return undefined;
    const refunded = refunds.reduce((sum, refund) => sum + BigInt(refund.amount), 0n);
    const income = BigInt(row.expert_amount ?? '0');
    const fee = BigInt(row.platform_amount ?? '0');
    const channel = this.gateway.provider;
    const transactionId = payment.channel_trade_no!;
    if (refunded + income + fee !== BigInt(payment.amount)) return { state: 'manual' };
    const receiver = row.receiver_enc ? decryptField(row.receiver_enc) : '';
    const splitNo = row.operation_no;
    if (payment.channel === 'wechat' && channel.wechat) {
      const wechat = channel.wechat;
      let splitRef = '';
      if (income > 0n) {
        if (row.receiver_type !== 'MERCHANT_ID' && row.receiver_type !== 'PERSONAL_OPENID')
          return { state: 'manual' };
        const input = {
          transactionId,
          splitNo,
          receiver,
          receiverType: row.receiver_type,
          income,
        } as const;
        const result = await queryOrSubmit(
          () => wechat.querySplit(input),
          () => wechat.submitSplit(input),
        );
        if (result.state !== 'succeeded') {
          return {
            state: result.state === 'failed' ? 'manual' : 'processing',
            reference: result.splitId,
          };
        }
        splitRef = result.splitId;
      }
      const unfreezeNo = `u_${splitNo}`;
      const release = await queryOrSubmit(
        () => wechat.queryUnfreeze(transactionId, unfreezeNo),
        () => wechat.unfreeze(transactionId, unfreezeNo),
      );
      return { state: release.state, reference: splitRef || release.splitId };
    }
    if (payment.channel === 'alipay' && channel.alipay) {
      const alipay = channel.alipay;
      if (income <= 0n) return { state: 'manual' };
      const input = { transactionId, splitNo, receiver, income };
      const result = await queryOrSubmit(
        () => alipay.querySplit(input),
        () => alipay.submitSplit(input),
      );
      return {
        state: result.state === 'failed' ? 'manual' : result.state,
        reference: result.splitId,
      };
    }
    return { state: 'manual' };
  }

  private async complete(row: Operation, reference: string) {
    await this.db.transaction().execute(async (tx) => {
      const order = row.order_id
        ? await tx
            .selectFrom('orders')
            .selectAll()
            .where('id', '=', row.order_id)
            .forUpdate()
            .executeTakeFirstOrThrow()
        : undefined;
      const now = new Date();
      const updated = await tx
        .updateTable('external_payment_operations')
        .set({ status: 'succeeded', provider_ref: reference, completed_at: now })
        .where('operation_no', '=', row.operation_no)
        .where('status', '=', 'pending')
        .returning('operation_no')
        .executeTakeFirst();
      if (!updated) return;
      if (row.kind === 'refund') {
        await tx
          .updateTable('refunds')
          .set({ status: 'succeeded', channel_refund_no: reference })
          .where('refund_no', '=', row.refund_no)
          .where('status', '=', 'processing')
          .execute();
      } else if (order) {
        await this.ledger.postPlatformIncome(tx, order.id, BigInt(row.platform_amount ?? '0'));
        if (order.status === 'completed') {
          await tx
            .updateTable('orders')
            .set({ settled_at: now })
            .where('id', '=', order.id)
            .where('status', '=', 'completed')
            .execute();
        }
      }
      if (order?.status !== 'refunding') return;
      const pending = await tx
        .selectFrom('external_payment_operations')
        .select('operation_no')
        .where('order_id', '=', order.id)
        .where('status', '!=', 'succeeded')
        .executeTakeFirst();
      if (!pending) {
        await this.orderState.transition(tx, order, 'refunded', {
          note: '渠道退款和余款结算已确认',
          patch: { settled_at: BigInt(order.expert_income) > 0n ? now : null },
        });
      }
    });
  }
}

@Module({
  imports: [LedgerModule, ProvidersModule, OrderStateModule],
  providers: [ExternalFunds],
  exports: [ExternalFunds],
})
export class ExternalFundsModule {}
