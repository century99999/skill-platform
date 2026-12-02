import { Injectable } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { Database } from '../../../common/database';
import type { DB } from '../../../common/database.generated';
import { ApiError } from '../../../common/http';
import { IdempotencyService } from '../../../common/idempotency';
import { LedgerService } from '../../../common/ledger';
import { centsForResponse } from '../../../common/money';
import {
  PaymentGateway,
  type GatewayNotice,
  type PaymentChannel,
} from '../../../providers/payment.provider';
import { integerSetting } from './checkout.service';
import { assertTransition, type Order, OrderStateMachine } from './order-state';

import { DemandService } from '../demands/demand.service';
import { PaymentRecords, type Payment } from '../payment-records';

@Injectable()
export class OrderPayments {
  constructor(
    private readonly db: Database,
    private readonly idempotency: IdempotencyService,
    private readonly ledger: LedgerService,
    private readonly states: OrderStateMachine,
    private readonly gateway: PaymentGateway,
    private readonly records: PaymentRecords,
    private readonly demands: DemandService,
  ) {}

  async initiate(userId: string, id: string, method: PaymentChannel, key: string | undefined) {
    return this.idempotency.run(userId, `pay:order:${id}`, key, method, async (tx) => {
      const order = await this.lockOrder(tx, id);
      if (order.buyer_id !== userId) throw new ApiError(40302, '只有下单人可以付款');
      assertTransition(order.status, 'paid');
      await this.paymentWindow(tx, order);
      const amount = BigInt(order.total_amount);
      const channel = amount === 0n ? 'balance' : method;
      const existing = await tx
        .selectFrom('payments')
        .selectAll()
        .where('biz_type', '=', 'order')
        .where('biz_id', '=', order.id)
        .where('status', 'in', ['created', 'succeeded'])
        .forUpdate()
        .executeTakeFirst();
      if (existing && existing.channel !== channel)
        throw new ApiError(40901, '本订单已有其他支付方式的待支付记录');
      const payment =
        existing ??
        (await this.records.create(tx, { type: 'order', id }, userId, channel, order.total_amount));

      if (payment.channel === 'balance') {
        const saved = await this.succeed(tx, order, payment, payment.payment_no, userId);
        return {
          ...saved,
          channel: 'balance',
          amount: centsForResponse(payment.amount),
          pay_params: null,
        };
      }
      return this.records.present(payment);
    });
  }

  async onNotice(
    channel: 'wechat' | 'alipay',
    body: GatewayNotice,
    raw: Buffer,
    signature: string,
  ) {
    await this.gateway.provider.verifyNotification(channel, raw, signature);
    const payment = await this.db
      .selectFrom('payments')
      .select(['id', 'channel', 'biz_id', 'biz_type'])
      .where('payment_no', '=', body.payment_no)
      .executeTakeFirst();
    if (
      !payment ||
      payment.channel !== channel ||
      !['order', 'demand'].includes(payment.biz_type)
    ) {
      throw new ApiError(40001, '支付记录无效');
    }
    return payment.biz_type === 'demand'
      ? this.demands.paymentCallback(payment.biz_id, payment.id, body.trade_no)
      : this.applyCallback(payment.id, payment.biz_id, body.trade_no);
  }

  async devSucceed(userId: string, id: string) {
    if (!this.gateway.provider.mock) throw new ApiError(40302, '模拟支付不可用');
    const payment = await this.db
      .selectFrom('payments')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (
      !payment ||
      payment.user_id !== userId ||
      payment.channel === 'balance' ||
      !['order', 'demand'].includes(payment.biz_type)
    ) {
      throw new ApiError(40302, '无权模拟此支付');
    }
    const trade = `mock-${payment.payment_no}`;
    return payment.biz_type === 'demand'
      ? this.demands.paymentCallback(payment.biz_id, payment.id, trade)
      : this.applyCallback(payment.id, payment.biz_id, trade);
  }

  async closeCreated(tx: Transaction<DB>, id: string) {
    await this.records.closeCreated(tx, { type: 'order', id });
  }

  async refund(tx: Transaction<DB>, order: Order, amount: bigint, reason: string | undefined) {
    if (amount <= 0n) return;
    const payment = await this.settledPayment(tx, order);
    await this.records.refund(tx, payment, { type: 'order', id: order.id }, amount, reason);
  }

  async settle(tx: Transaction<DB>, order: Order, income: bigint, fee: bigint) {
    if (income === 0n && fee === 0n) return;
    const payment = await this.settledPayment(tx, order);
    if (payment.channel === 'balance' || this.gateway.provider.mock) {
      if (income > 0n) {
        await this.ledger.post(tx, {
          userId: order.expert_id,
          account: 'balance',
          change: income,
          purpose: 'order_income',
          bizType: 'order',
          bizId: order.id,
        });
      }
    } else {
      await this.gateway.provider.split({
        ...this.records.external(payment),
        orderId: order.id,
        expertId: order.expert_id,
        expertIncome: income,
        platformFee: fee,
      });
    }
    await this.ledger.postPlatformIncome(tx, order.id, fee);
  }

  private async applyCallback(paymentId: string, orderId: string, tradeNo: string) {
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lockOrder(tx, orderId);
      const payment = await tx
        .selectFrom('payments')
        .selectAll()
        .where('id', '=', paymentId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      return this.succeed(tx, order, payment, tradeNo);
    });
  }

  private async succeed(
    tx: Transaction<DB>,
    order: Order,
    payment: Payment,
    tradeNo: string,
    actor?: string,
  ) {
    const result = { payment_id: payment.id, payment_no: payment.payment_no, status: 'succeeded' };
    if (payment.status === 'succeeded') {
      if (payment.channel_trade_no !== tradeNo) throw new ApiError(40901, '支付流水冲突');
      return result;
    }
    assertTransition(order.status, 'paid');
    await this.paymentWindow(tx, order);
    if (payment.status !== 'created' || payment.amount !== order.total_amount) {
      throw new ApiError(40901, '支付状态或金额不一致');
    }
    const now = new Date();
    await this.records.succeed(tx, payment, { type: 'order', id: order.id }, tradeNo, now);
    await tx
      .updateTable('user_coupons')
      .set({ status: 'used' })
      .where('order_id', '=', order.id)
      .where('status', '=', 'locked')
      .execute();
    if (order.skill_id) {
      await tx
        .updateTable('skills')
        .set((eb) => ({ order_count: eb('order_count', '+', 1) }))
        .where('id', '=', order.skill_id)
        .execute();
    }
    await this.states.transition(tx, order, 'paid', { actorId: actor, patch: { paid_at: now } });
    return result;
  }

  private async paymentWindow(tx: Transaction<DB>, order: Order) {
    const minutes = await integerSetting(tx, 'order_payment_timeout_minutes', 15);
    if (order.created_at.getTime() + minutes * 60000 <= Date.now()) {
      throw new ApiError(40901, '订单已超过付款时限');
    }
  }

  private async lockOrder(tx: Transaction<DB>, id: string) {
    const order = await tx
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!order) throw new ApiError(40001, '订单不存在');
    return order;
  }

  private async settledPayment(tx: Transaction<DB>, order: Order) {
    const payment = await tx
      .selectFrom('payments')
      .selectAll()
      .where('status', '=', 'succeeded')
      .where('biz_type', '=', order.source === 'demand' ? 'demand' : 'order')
      .where('biz_id', '=', order.source === 'demand' ? order.demand_id : order.id)
      .executeTakeFirst();
    if (!payment) throw new ApiError(40901, '订单没有有效的支付记录');
    return payment;
  }
}
