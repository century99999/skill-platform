import { Injectable } from '@nestjs/common';
import type { DigitalDto } from './order.dto';
import { sql, type Transaction } from 'kysely';
import { Database } from '../../../common/database';
import type { DB } from '../../../common/database.generated';
import { ApiError } from '../../../common/http';
import { IdempotencyService } from '../../../common/idempotency';
import { LedgerService } from '../../../common/ledger';
import { basisPoints, centsForResponse } from '../../../common/money';
import {
  PaymentGateway,
  type ExternalChannel,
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

  async status(user: string, id: string) {
    const row = await this.db
      .selectFrom('payments')
      .select(['id', 'status'])
      .where('user_id', '=', user)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw new ApiError(40302, '无权查看此支付');
    return row;
  }

  async digital(user: string, body: DigitalDto, key?: string) {
    return this.idempotency.run(user, 'pay:digital', key, body, async (tx) => {
      const coin =
        body.kind === 'coin'
          ? await tx
              .selectFrom('coin_products')
              .selectAll()
              .where('id', '=', body.product_id)
              .where('platform', '=', 'android')
              .where('is_enabled', '=', true)
              .executeTakeFirst()
          : null;
      const vip =
        body.kind === 'vip'
          ? await tx
              .selectFrom('vip_plans')
              .selectAll()
              .where('id', '=', body.product_id)
              .where('is_enabled', '=', true)
              .executeTakeFirst()
          : null;
      const product = coin ?? vip;
      if (!product || BigInt(product.price_cny) <= 0n) throw new ApiError(40001, '商品不可用');
      const {
        rows: [{ id }],
      } = await sql<{ id: string }>`select nextval('digital_purchase_id') as id`.execute(tx);
      const payment = await this.records.create(
        tx,
        { type: 'digital', id },
        user,
        body.channel,
        product.price_cny,
        new Date(Date.now() + 900000),
        {
          digital_product: coin?.iap_product_id ?? vip?.product_id ?? null,
          digital_coins: coin
            ? (BigInt(coin.coin_amount) + BigInt(coin.bonus_coin)).toString()
            : null,
          digital_level: vip?.vip_level ?? null,
          digital_days: vip?.duration_days ?? null,
        },
      );
      return this.records.present(payment);
    });
  }

  private async fulfill(id: string, trade: string) {
    return this.db.transaction().execute(async (tx) => {
      const p = await tx
        .selectFrom('payments')
        .selectAll()
        .where('id', '=', id)
        .where('biz_type', '=', 'digital')
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (p.status === 'succeeded' && p.channel_trade_no === trade) return { status: p.status };
      if (!p.digital_product) throw new ApiError(40901, '缺少商品快照');
      const user = await tx
        .selectFrom('users')
        .select(['id', 'vip_expires_at', 'vip_level'])
        .where('id', '=', p.user_id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const now = new Date();
      await this.records.succeed(tx, p, { type: 'digital', id: p.biz_id }, trade, now);
      const expiry = p.digital_days
        ? new Date(
            Math.max(
              +now,
              user.vip_level === p.digital_level ? (user.vip_expires_at?.getTime() ?? 0) : 0,
            ) +
              86400000 * p.digital_days,
          )
        : null;
      const row = await tx
        .insertInto('iap_transactions')
        .values({
          platform: 'android',
          user_id: user.id,
          transaction_id: 'android:' + p.payment_no,
          product_id: p.digital_product,
          product_type: expiry ? 'vip_subscription' : 'coin',
          status: 'verified',
          credited_coins: p.digital_coins ?? '0',
          granted_vip_level: p.digital_level,
          purchased_at: now,
          expires_at: expiry,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (p.digital_coins)
        await this.ledger.post(tx, {
          account: 'coin',
          userId: user.id,
          change: BigInt(p.digital_coins),
          purpose: 'coin_recharge',
          bizType: 'iap',
          bizId: row.id,
        });
      else if (
        expiry &&
        p.digital_level &&
        (user.vip_level <= p.digital_level || !user.vip_expires_at || user.vip_expires_at <= now)
      )
        await tx
          .updateTable('users')
          .set({ vip_level: p.digital_level, vip_expires_at: expiry })
          .where('id', '=', user.id)
          .execute();
      return { status: 'succeeded' };
    });
  }

  async initiate(userId: string, id: string, method: PaymentChannel, key: string | undefined) {
    return this.idempotency.run(userId, `pay:order:${id}`, key, method, async (tx) => {
      const order = await this.lockOrder(tx, id);
      if (order.buyer_id !== userId) throw new ApiError(40302, '只有下单人可以付款');
      assertTransition(order.status, 'paid');
      const expiry = await this.paymentWindow(tx, order);
      const amount = BigInt(order.total_amount);
      const channel = amount === 0n ? 'balance' : method;
      this.records.checkSplitLimit(channel, amount, basisPoints(order.platform_fee_rate));
      await this.records.recipient(tx, channel, order.expert_id);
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
        (await this.records.create(
          tx,
          { type: 'order', id },
          userId,
          channel,
          order.total_amount,
          expiry,
        ));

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
      .select(['id', 'channel', 'biz_id', 'biz_type', 'channel_mode'])
      .where('payment_no', '=', body.payment_no)
      .executeTakeFirst();
    if (
      !payment ||
      payment.channel !== channel ||
      payment.channel_mode !== 'mock' ||
      !['order', 'demand', 'digital'].includes(payment.biz_type)
    ) {
      throw new ApiError(40001, '支付记录无效');
    }
    if (payment.biz_type === 'digital') return this.fulfill(payment.id, body.trade_no);
    return payment.biz_type === 'demand'
      ? this.demands.paymentCallback(payment.biz_id, payment.id, body.trade_no)
      : this.applyCallback(payment.id, payment.biz_id, body.trade_no);
  }

  async channelNotice(channel: ExternalChannel, raw: Buffer, headers: Headers) {
    const provider = this.gateway.provider;
    const notice =
      channel === 'wechat'
        ? provider.wechat?.decodeNotice(raw, headers)
        : provider.alipay?.decodeNotice(raw);
    if (!notice) throw new ApiError(40101, '渠道支付回调不可用');
    if (notice.kind === 'ignored') return;

    const payment = await this.db
      .selectFrom('payments')
      .selectAll()
      .where('payment_no', '=', notice.paymentNo)
      .executeTakeFirst();
    if (
      !payment ||
      payment.channel !== channel ||
      payment.channel_mode !== 'live' ||
      (payment.biz_type !== 'order' &&
        payment.biz_type !== 'demand' &&
        payment.biz_type !== 'digital') ||
      BigInt(payment.amount) !== notice.total ||
      (payment.channel_trade_no && payment.channel_trade_no !== notice.transactionId)
    ) {
      throw new ApiError(40901, '支付渠道、流水或金额无效');
    }
    if (notice.kind === 'payment') {
      if (payment.biz_type === 'digital') {
        await this.fulfill(payment.id, notice.transactionId);
        return;
      }
      if (payment.biz_type === 'demand') {
        await this.demands.paymentCallback(
          payment.biz_id,
          payment.id,
          notice.transactionId,
          notice.paidAt,
        );
      } else {
        await this.applyCallback(payment.id, payment.biz_id, notice.transactionId, notice.paidAt);
      }
      return;
    }

    await this.db.transaction().execute(async (tx) => {
      const local = await tx
        .selectFrom('refunds')
        .select(['payment_id', 'amount', 'channel_refund_no'])
        .where('refund_no', '=', notice.refundNo)
        .executeTakeFirst();
      if (
        local &&
        (local.payment_id !== payment.id ||
          (notice.kind === 'refund' &&
            (BigInt(local.amount) !== notice.refund ||
              (local.channel_refund_no !== null && local.channel_refund_no !== notice.refundId))))
      ) {
        throw new ApiError(40901, '退款流水或金额无效');
      }
      await tx
        .insertInto('external_refund_notices')
        .values({
          channel,
          payment_id: payment.id,
          refund_no: notice.refundNo,
          channel_trade_no: notice.transactionId,
          amount: notice.kind === 'refund' ? notice.refund.toString() : null,
          channel_refund_no: notice.kind === 'refund' ? notice.refundId : null,
          state: notice.kind === 'refund' ? notice.state : 'query',
        })
        .onConflict((conflict) => conflict.columns(['channel', 'refund_no', 'state']).doNothing())
        .execute();
    });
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
      payment.channel_mode !== 'mock' ||
      payment.channel === 'balance' ||
      !['order', 'demand', 'digital'].includes(payment.biz_type)
    ) {
      throw new ApiError(40302, '无权模拟此支付');
    }
    const trade = `mock-${payment.payment_no}`;
    if (payment.biz_type === 'digital') return this.fulfill(payment.id, trade);
    return payment.biz_type === 'demand'
      ? this.demands.paymentCallback(payment.biz_id, payment.id, trade)
      : this.applyCallback(payment.id, payment.biz_id, trade);
  }

  async closeCreated(tx: Transaction<DB>, id: string) {
    await this.records.closeCreated(tx, { type: 'order', id });
  }

  async refund(tx: Transaction<DB>, order: Order, amount: bigint, reason: string | undefined) {
    if (amount <= 0n) return true;
    const payment = await this.settledPayment(tx, order);
    return this.records.refund(tx, payment, { type: 'order', id: order.id }, amount, reason);
  }

  async settle(tx: Transaction<DB>, order: Order, income: bigint, fee: bigint) {
    if (income === 0n && fee === 0n) return true;
    const payment = await this.settledPayment(tx, order);
    if (payment.channel_mode !== 'live') {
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
      const channel = this.records.external(payment).channel;
      const receiver =
        income > 0n ? await this.records.recipient(tx, channel, order.expert_id) : undefined;
      await tx
        .insertInto('external_payment_operations')
        .values({
          operation_no: `s_order_${order.id}`,
          payment_id: payment.id,
          kind: 'split',
          order_id: order.id,
          expert_amount: income.toString(),
          platform_amount: fee.toString(),
          receiver_type: receiver?.account_type,
          receiver_enc: receiver?.account_enc,
        })
        .onConflict((conflict) => conflict.column('operation_no').doNothing())
        .execute();
      return false;
    }
    await this.ledger.postPlatformIncome(tx, order.id, fee);
    return true;
  }

  private async applyCallback(paymentId: string, orderId: string, tradeNo: string, paidAt?: Date) {
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lockOrder(tx, orderId);
      const payment = await tx
        .selectFrom('payments')
        .selectAll()
        .where('id', '=', paymentId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (
        paidAt &&
        payment.status !== 'succeeded' &&
        (order.status !== 'pending_payment' ||
          payment.status !== 'created' ||
          !payment.expires_at ||
          paidAt > payment.expires_at)
      ) {
        if (payment.amount !== order.total_amount) throw new ApiError(40901, '支付金额不一致');
        const business = { type: 'order', id: order.id } as const;
        const captured = await this.records.succeed(tx, payment, business, tradeNo, paidAt, true);
        await this.records.refund(
          tx,
          captured,
          business,
          BigInt(captured.amount),
          '已关闭或超时的订单付款',
        );
        return {
          payment_id: captured.id,
          payment_no: captured.payment_no,
          status: captured.status,
        };
      }
      return this.succeed(tx, order, payment, tradeNo, undefined, paidAt);
    });
  }

  private async succeed(
    tx: Transaction<DB>,
    order: Order,
    payment: Payment,
    tradeNo: string,
    actor?: string,
    paidAt?: Date,
  ) {
    const result = { payment_id: payment.id, payment_no: payment.payment_no, status: 'succeeded' };
    if (payment.status === 'succeeded') {
      if (payment.channel_trade_no !== tradeNo) throw new ApiError(40901, '支付流水冲突');
      return result;
    }
    assertTransition(order.status, 'paid');
    if (!paidAt) await this.paymentWindow(tx, order);
    if (payment.status !== 'created' || payment.amount !== order.total_amount) {
      throw new ApiError(40901, '支付状态或金额不一致');
    }
    const now = paidAt ?? new Date();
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
    const expires = new Date(+order.created_at + minutes * 60000);
    if (+expires <= Date.now()) throw new ApiError(40901, '订单已超过付款时限');
    return expires;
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
