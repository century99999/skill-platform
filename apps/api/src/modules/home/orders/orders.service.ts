import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { Database } from '../../../common/database';
import type { DB } from '../../../common/database.generated';
import { awardGradeTask } from '../../../common/grade-tasks';
import { ApiError } from '../../../common/http';
import { IdempotencyService } from '../../../common/idempotency';
import { basisPoints, centsForResponse } from '../../../common/money';
import { makePage, readCursor } from '../../../common/pagination';
import { allowInteraction } from '../../../common/relationships';
import { ContentAudit } from '../../../providers/content-audit.provider';
import { enqueuePush } from '../../../providers/push.provider';
import { DemandService } from '../demands/demand.service';
import { point, readCoordinates } from '../geo';
import { CheckoutService, integerSetting } from './checkout.service';
import type {
  CancelOrderDto,
  DisputeDto,
  OptionalPointDto,
  OrderPageDto,
  OrderQuoteDto,
  ReviewDto,
  SosDto,
} from './order.dto';
import { OrderPayments } from './order-payments.service';
import { assertTransition, type Order, OrderStateMachine } from './order-state';

const terminal = ['cancelled', 'completed', 'refunded'];
const offlineActive = ['paid', 'accepted', 'in_service', 'pending_confirm', 'disputed'];
const hour = 3600000;

export function presentOrder(record: Order) {
  const { buyer_id, buyer_anonymous, ...summary } = record;
  const amounts = {
    unit_price: centsForResponse(summary.unit_price),
    trip_fee: centsForResponse(summary.trip_fee),
    coupon_discount: centsForResponse(summary.coupon_discount),
    total_amount: centsForResponse(summary.total_amount),
    platform_fee: centsForResponse(summary.platform_fee),
    expert_income: centsForResponse(summary.expert_income),
  };
  return {
    ...summary,
    ...(buyer_anonymous ? {} : { buyer_id }),
    ...(buyer_anonymous ? { buyer_anonymous } : {}),
    ...amounts,
    service_location: undefined,
    buyer_deleted_at: undefined,
    expert_deleted_at: undefined,
  };
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly db: Database,
    private readonly idempotency: IdempotencyService,
    private readonly checkout: CheckoutService,
    private readonly payment: OrderPayments,
    private readonly states: OrderStateMachine,
    private readonly content: ContentAudit,
    private readonly demands: DemandService,
  ) {}

  async create(buyer: string, body: OrderQuoteDto, key: string | undefined) {
    return this.idempotency.run(buyer, 'create:order', key, body, async (tx) => {
      const quote = await this.checkout.calculate(tx, buyer, body, true);
      const order = await tx
        .insertInto('orders')
        .values({
          order_no: `o_${randomUUID().replaceAll('-', '')}`,
          source: 'skill',
          skill_id: quote.skillId,
          buyer_id: buyer,
          expert_id: quote.expertId,
          service_mode: body.service_mode,
          quantity: body.quantity,
          unit_price: quote.unit.toString(),
          trip_fee: quote.trip.toString(),
          trip_distance_fallback: quote.tripDistanceFallback,
          coupon_discount: quote.discount.toString(),
          total_amount: quote.total.toString(),
          platform_fee_rate: quote.rate,
          service_start_at: quote.start,
          service_address: body.service_address?.trim() || null,
          service_location: quote.position ? point(quote.position) : null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      if (quote.couponId) await this.checkout.lockCoupon(tx, quote.couponId, order.id);
      await this.states.initial(tx, order, buyer);
      return presentOrder(order);
    });
  }

  async list(userId: string, input: OrderPageDto) {
    const expert = input.role === 'expert';
    const scope = `orders:${userId}:${expert ? 'expert' : 'buyer'}:${input.status ?? ''}`;
    const cursor = readCursor(input.cursor, scope);
    const limit = input.limit ?? 20;
    let query = this.db
      .selectFrom('orders')
      .selectAll()
      .where(expert ? 'expert_id' : 'buyer_id', '=', userId)
      .where(expert ? 'expert_deleted_at' : 'buyer_deleted_at', 'is', null);
    if (input.status) query = query.where('status', '=', input.status);
    if (cursor) query = query.where('id', '<', cursor.id);
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({ ...presentOrder(row), sort_key: row.id })),
      limit,
      scope,
    );
  }

  async detail(userId: string, id: string) {
    const order = await this.db
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!order) throw new ApiError(40001, '订单不存在');
    this.role(order, userId);
    if (order.buyer_id === userId ? order.buyer_deleted_at : order.expert_deleted_at) {
      throw new ApiError(40001, '订单已隐藏');
    }
    const [events, review, dispute] = await Promise.all([
      this.db
        .selectFrom('order_events')
        .select([
          'id',
          'from_status',
          'to_status',
          'actor_id',
          'note',
          'event_kind',
          'refund_amount',
          'created_at',
        ])
        .where('order_id', '=', id)
        .orderBy('id')
        .execute(),
      this.db
        .selectFrom('reviews')
        .select(['id', 'rating', 'content', 'images', 'is_anonymous', 'reply', 'created_at'])
        .where('order_id', '=', id)
        .executeTakeFirst(),
      this.db
        .selectFrom('disputes')
        .select(['id', 'status', 'reason', 'resolution', 'created_at'])
        .where('order_id', '=', id)
        .orderBy('id', 'desc')
        .executeTakeFirst(),
    ]);
    return {
      ...presentOrder(order),
      events: events.map((event) =>
        order.buyer_anonymous && event.actor_id === order.buyer_id
          ? { ...event, actor_id: null }
          : event,
      ),
      review: review ?? null,
      dispute: dispute ?? null,
    };
  }

  async accept(userId: string, id: string) {
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lock(tx, id);
      this.requireRole(order, userId, 'expert');
      assertTransition(order.status, 'accepted');
      const acceptMinutes = await integerSetting(tx, 'order_accept_timeout_minutes', 30);
      if (!order.paid_at || order.paid_at.getTime() + acceptMinutes * 60000 <= Date.now()) {
        throw new ApiError(40901, '订单已超过接单时限');
      }
      return presentOrder(
        await this.states.transition(tx, order, 'accepted', {
          actorId: userId,
          patch: { accepted_at: new Date() },
        }),
      );
    });
  }

  async reject(userId: string, id: string) {
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lock(tx, id);
      this.requireRole(order, userId, 'expert');
      if (order.status !== 'paid') throw new ApiError(40901, '当前状态不能拒单');
      return this.cancelPaid(tx, order, '达人拒单', userId);
    });
  }

  async checkin(userId: string, id: string, body: OptionalPointDto) {
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lock(tx, id);
      this.requireRole(order, userId, 'expert');
      const location = readCoordinates(body);
      if (order.service_mode !== 'online' && !location)
        throw new ApiError(40001, '线下签到需要经纬度');
      return presentOrder(
        await this.states.transition(tx, order, 'in_service', {
          actorId: userId,
          location,
          patch: { started_at: new Date() },
        }),
      );
    });
  }

  async finish(userId: string, id: string) {
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lock(tx, id);
      this.requireRole(order, userId, 'expert');
      return presentOrder(
        await this.states.transition(tx, order, 'pending_confirm', {
          actorId: userId,
          patch: { finished_at: new Date() },
        }),
      );
    });
  }

  async confirm(userId: string, id: string) {
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lock(tx, id);
      this.requireRole(order, userId, 'buyer');
      if (order.status !== 'pending_confirm') throw new ApiError(40901, '当前状态不能确认完成');
      return this.complete(tx, order, userId);
    });
  }

  async cancel(userId: string, id: string, body: CancelOrderDto) {
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lock(tx, id);
      const role = this.role(order, userId);
      const reason = body.reason?.trim() || '主动取消';
      if (order.status === 'pending_payment' && role === 'buyer') {
        return this.cancelUnpaid(tx, order, reason, userId);
      }
      if (order.status === 'paid') return this.cancelPaid(tx, order, reason, userId);
      if (order.status !== 'accepted') throw new ApiError(40901, '该状态应通过纠纷处理');

      const amount = BigInt(order.total_amount);
      const startsSoon = order.service_start_at.getTime() - Date.now() < 24 * hour;
      let refund = amount;
      if (role === 'buyer' && startsSoon) {
        const fraction = await integerSetting(tx, 'order_cancel_partial_rate_bps', 8000);
        if (fraction > 10000) throw new Error('Invalid cancellation refund rate');
        refund = (amount * BigInt(fraction)) / 10000n;
      }
      const refunding = await this.states.transition(tx, order, 'refunding', {
        actorId: userId,
        note: reason,
        patch: { cancel_reason: reason, expert_income: (amount - refund).toString() },
      });
      const refunded = await this.payment.refund(tx, refunding, refund, reason);
      const settled = await this.payment.settle(tx, refunding, amount - refund, 0n);
      if (role === 'expert') {
        const penalty = await integerSetting(tx, 'order_expert_cancel_penalty', 5);
        await tx
          .updateTable('users')
          .set({ credit_score: sql<number>`greatest(0, credit_score - ${penalty}::int)` })
          .where('id', '=', order.expert_id)
          .execute();
      }
      if (!refunded || !settled) return presentOrder(refunding);
      return presentOrder(
        await this.states.transition(tx, refunding, 'refunded', {
          actorId: userId,
          note: reason,
          patch: {
            cancel_reason: reason,
            expert_income: (amount - refund).toString(),
            settled_at: amount > refund ? new Date() : null,
          },
        }),
      );
    });
  }

  async dispute(userId: string, id: string, body: DisputeDto) {
    const reason = body.reason.trim();
    if (!reason) throw new ApiError(40001, '请输入纠纷原因');
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lock(tx, id);
      this.role(order, userId);
      const next = await this.states.transition(tx, order, 'disputed', { actorId: userId });
      const dispute = await tx
        .insertInto('disputes')
        .values({
          order_id: id,
          opener_id: userId,
          reason,
          evidence: body.evidence ?? [],
        })
        .returning(['id', 'status'])
        .executeTakeFirstOrThrow();
      return { ...presentOrder(next), dispute };
    });
  }

  async review(userId: string, id: string, body: ReviewDto) {
    const content = body.content?.trim();
    const result = await this.db.transaction().execute(async (tx) => {
      const order = await this.lock(tx, id);
      this.requireRole(order, userId, 'buyer');
      if (order.status !== 'completed') throw new ApiError(40901, '服务完成后才能评价');
      await allowInteraction(tx, userId, order.expert_id);
      if (content) {
        const pending = await this.content.submission(
          tx,
          { scope: 'review_order', user: userId, target: id },
          'text',
          content,
        );
        if (pending) return pending;
      }
      if (order.skill_id) {
        await tx
          .selectFrom('skills')
          .select('id')
          .where('id', '=', order.skill_id)
          .forUpdate()
          .executeTakeFirstOrThrow();
      }
      const review = await tx
        .insertInto('reviews')
        .values({
          order_id: id,
          reviewer_id: userId,
          expert_id: order.expert_id,
          skill_id: order.skill_id,
          rating: body.rating,
          content: content || null,
          images: body.images ?? [],
          is_anonymous: body.is_anonymous ?? false,
        })
        .onConflict((conflict) => conflict.column('order_id').doNothing())
        .returning(['id', 'rating', 'content', 'images', 'is_anonymous', 'created_at'])
        .executeTakeFirst();
      if (!review) throw new ApiError(40901, '订单已评价');

      if (order.skill_id) {
        await sql`
          update skills set rating_avg = ratings.average, rating_count = ratings.total
          from (select round(avg(rating), 2) as average, count(*)::int as total
                from reviews where skill_id = ${order.skill_id}) ratings where id = ${order.skill_id}
        `.execute(tx);
      }
      return review;
    });
    if (result instanceof ApiError) throw result;
    return result;
  }

  async reply(userId: string, reviewId: string, body: string) {
    const text = body.trim();
    if (!text) throw new ApiError(40001, '请输入回复内容');
    const result = await this.db.transaction().execute(async (tx) => {
      const review = await tx
        .selectFrom('reviews')
        .select(['id', 'reviewer_id', 'expert_id'])
        .where('id', '=', reviewId)
        .forUpdate()
        .executeTakeFirst();
      if (!review || review.expert_id !== userId) throw new ApiError(40302, '无权回复该评价');
      await allowInteraction(tx, userId, review.reviewer_id);
      const pending = await this.content.submission(
        tx,
        { scope: 'reply_review', user: userId, target: reviewId },
        'text',
        text,
      );
      if (pending) return pending;
      await tx.updateTable('reviews').set({ reply: text }).where('id', '=', review.id).execute();
      return { id: review.id, reply: text };
    });
    if (result instanceof ApiError) throw result;
    return result;
  }

  async remove(user: string, id: string) {
    return this.db.transaction().execute(async (tx) => {
      const order = await this.lock(tx, id);
      const role = this.role(order, user);
      if (!terminal.includes(order.status)) throw new ApiError(40901, '进行中的订单不能隐藏');
      const column = role === 'buyer' ? 'buyer_deleted_at' : 'expert_deleted_at';
      if (!order[column])
        await tx
          .updateTable('orders')
          .set({ [column]: new Date() })
          .where('id', '=', id)
          .execute();
      return { id, deleted: true };
    });
  }

  async sos(user: string, body: SosDto) {
    const record = await this.db.transaction().execute(async (tx) => {
      const order = await tx
        .selectFrom('orders')
        .selectAll()
        .where('order_no', '=', body.order_no)
        .forUpdate()
        .executeTakeFirst();
      if (!order) throw new ApiError(40001, '订单不存在');
      this.role(order, user);
      if (order.service_mode === 'online' || !offlineActive.includes(order.status)) {
        throw new ApiError(40901, '仅进行中的线下订单支持求助');
      }
      const event = await tx
        .insertInto('order_sos_events')
        .values({ order_id: order.id, user_id: user, location: point(body) })
        .returning('id')
        .executeTakeFirstOrThrow();
      await enqueuePush(tx, `sos:${event.id}`, null, 'support_sos');
      return event;
    });
    return { id: record.id, received: true };
  }

  async sweepTimeouts(now = new Date()) {
    await this.idempotency.pruneExpired(now);
    const [payMinutes, acceptMinutes] = await Promise.all([
      integerSetting(this.db, 'order_payment_timeout_minutes', 15),
      integerSetting(this.db, 'order_accept_timeout_minutes', 30),
    ]);
    const unpaid = new Date(now.getTime() - payMinutes * 60000);
    const unaccepted = new Date(now.getTime() - acceptMinutes * 60000);
    const due = await this.db
      .selectFrom('orders')
      .select('id')
      .where((eb) =>
        eb.or([
          eb.and([eb('status', '=', 'pending_payment'), eb('created_at', '<=', unpaid)]),
          eb.and([eb('status', '=', 'paid'), eb('paid_at', '<=', unaccepted)]),
        ]),
      )
      .orderBy('id')
      .limit(100)
      .execute();
    for (const item of due) {
      await this.db.transaction().execute(async (tx) => {
        const current = await this.lock(tx, item.id);
        if (current.status === 'pending_payment' && current.created_at <= unpaid) {
          await this.cancelUnpaid(tx, current, '付款超时');
        } else if (current.status === 'paid' && current.paid_at && current.paid_at <= unaccepted) {
          await this.cancelPaid(tx, current, '达人接单超时');
        }
      });
    }
    return due.length;
  }

  async autoConfirm(now = new Date()) {
    const cutoff = new Date(
      now.getTime() - (await integerSetting(this.db, 'order_auto_confirm_hours', 48)) * hour,
    );
    const due = await this.db
      .selectFrom('orders')
      .select('id')
      .where('status', '=', 'pending_confirm')
      .where('finished_at', '<=', cutoff)
      .orderBy('id')
      .limit(100)
      .execute();
    for (const item of due) {
      await this.db.transaction().execute(async (tx) => {
        const current = await this.lock(tx, item.id);
        if (
          current.status === 'pending_confirm' &&
          current.finished_at &&
          current.finished_at <= cutoff
        ) {
          await this.complete(tx, current);
        }
      });
    }
    return due.length;
  }

  private async cancelUnpaid(tx: Transaction<DB>, order: Order, reason: string, actor?: string) {
    await this.payment.closeCreated(tx, order.id);
    await tx
      .updateTable('user_coupons')
      .set({
        order_id: null,
        status: sql<string>`case when expires_at <= now() then 'expired' else 'unused' end`,
      })
      .where('order_id', '=', order.id)
      .where('status', '=', 'locked')
      .execute();
    return presentOrder(
      await this.states.transition(tx, order, 'cancelled', {
        actorId: actor,
        note: reason,
        patch: { cancel_reason: reason },
      }),
    );
  }

  private async cancelPaid(tx: Transaction<DB>, order: Order, reason: string, actor?: string) {
    const refunded = await this.payment.refund(tx, order, BigInt(order.total_amount), reason);
    return presentOrder(
      await this.states.transition(tx, order, refunded ? 'refunded' : 'refunding', {
        actorId: actor,
        note: reason,
        patch: { cancel_reason: reason },
      }),
    );
  }

  async complete(
    tx: Transaction<DB>,
    order: Order,
    actor?: string,
    arbitration?: {
      kind: 'arbitration_release' | 'arbitration_partial';
      refund: bigint;
      reason: string;
    },
  ) {
    const total = BigInt(order.total_amount);
    const refund = arbitration?.refund ?? 0n;
    if (
      refund < 0n ||
      refund > total ||
      (arbitration?.kind === 'arbitration_partial' && (refund === 0n || refund === total))
    ) {
      throw new ApiError(40001, '部分退款金额必须大于零且小于实付');
    }
    if (arbitration && refund > 0n)
      await this.payment.refund(tx, order, refund, arbitration.reason);
    const remaining = total - refund;
    const fee = (remaining * basisPoints(order.platform_fee_rate)) / 10000n;
    const income = remaining - fee;
    const now = new Date();
    const settled = await this.payment.settle(tx, order, income, fee);
    const updated = await this.states.transition(tx, order, 'completed', {
      actorId: actor,
      note: arbitration
        ? refund
          ? '后台仲裁部分退款'
          : '后台仲裁放款'
        : actor
          ? undefined
          : '超时自动确认',
      event: arbitration ? { kind: arbitration.kind, refund } : undefined,
      patch: {
        confirmed_at: now,
        settled_at: settled ? now : null,
        expert_income: income.toString(),
        platform_fee: fee.toString(),
      },
    });
    await this.demands.completeLinked(tx, updated);
    for (const user of [order.buyer_id, order.expert_id].sort(
      (a, b) => a.length - b.length || a.localeCompare(b),
    )) {
      await awardGradeTask(tx, user, 'first_order', order.id);
    }
    return presentOrder(updated);
  }

  private role(order: Order, user: string): 'buyer' | 'expert' {
    if (order.buyer_id === user) return 'buyer';
    if (order.expert_id === user) return 'expert';
    throw new ApiError(40302, '无权访问该订单');
  }

  private requireRole(order: Order, user: string, role: 'buyer' | 'expert') {
    if (this.role(order, user) !== role) throw new ApiError(40302, '当前用户无权执行此订单操作');
  }

  private async lock(tx: Transaction<DB>, id: string) {
    const row = await tx
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new ApiError(40001, '订单不存在');
    return row;
  }
}
