import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { Database } from '../../../common/database';
import type { DB } from '../../../common/database.generated';
import { ApiError } from '../../../common/http';
import { IdempotencyService } from '../../../common/idempotency';
import { basisPoints, centsForResponse } from '../../../common/money';
import { allowInteraction } from '../../../common/relationships';
import type { PaymentChannel } from '../../../providers/payment.provider';
import { enqueuePush } from '../../../providers/push.provider';
import { ContentAudit } from '../../../providers/content-audit.provider';
import { point, readCoordinates } from '../geo';
import { integerSetting, setting } from '../orders/checkout.service';
import { OrderStateMachine, type Order } from '../orders/order-state';
import { PaymentRecords, type Payment } from '../payment-records';
import type { ApplyDemandDto, PublishDemandDto } from './demand.dto';
import { assertDemandTransition, DemandStateMachine, type Demand } from './demand-state';
import { presentApplication, presentDemand } from './demand-view';

@Injectable()
export class DemandService {
  constructor(
    private readonly db: Database,
    private readonly idem: IdempotencyService,
    private readonly states: DemandStateMachine,
    private readonly orders: OrderStateMachine,
    private readonly payments: PaymentRecords,
    private readonly audit: ContentAudit,
  ) {}

  publish(userId: string, body: PublishDemandDto, key?: string) {
    return this.idem.run(userId, 'create:demand', key, body, async (tx) => {
      const category = await tx
        .selectFrom('skill_categories')
        .select(['allow_onsite'])
        .where('id', '=', body.category_id)
        .where('is_enabled', '=', true)
        .executeTakeFirst();
      if (!category || (body.service_mode === 'onsite' && !category.allow_onsite))
        throw new ApiError(40001, '需求分类不可用');
      const user = await this.lockActiveUser(tx, userId);
      if (body.service_mode !== 'online') await this.requireVerified(tx, userId);
      const city = body.city_code ?? user.city_code;
      if (
        body.city_code &&
        !(await tx
          .selectFrom('cities')
          .select('code')
          .where('code', '=', body.city_code)
          .executeTakeFirst())
      ) {
        throw new ApiError(40001, '城市不可用');
      }
      const coords = readCoordinates(body);
      if (body.service_mode === 'onsite' && !coords)
        throw new ApiError(40001, '上门需求需要经纬度');
      const meeting = new Date(body.meeting_time);
      const now = new Date();
      if (meeting <= now) throw new ApiError(40001, '见面时间必须在将来');
      const theme = body.theme.trim();
      const description = body.description?.trim();
      if (!theme) throw new ApiError(40001, '请输入需求主题');
      const pending = await this.audit.submission(
        tx,
        { scope: 'publish_demand', user: userId },
        'text',
        [theme, description].filter(Boolean).join('\n'),
      );
      if (pending) return pending;
      const hours = await integerSetting(tx, 'demand_expire_hours', 72);
      let demand = await tx
        .insertInto('demands')
        .values({
          publisher_id: userId,
          demand_no: `d_${randomUUID().replaceAll('-', '')}`,
          category_id: body.category_id,
          theme,
          description,
          gender_pref: body.gender_pref ?? 0,
          is_anonymous: body.is_anonymous ?? false,
          service_mode: body.service_mode,
          meeting_time: meeting,
          city_code: city,
          address: body.address?.trim() || null,
          location: coords ? point(coords) : null,
          budget: String(body.budget),
          expires_at: new Date(Math.min(+meeting, +now + hours * 3600000)),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const paymentMinutes = await integerSetting(tx, 'order_payment_timeout_minutes', 15);
      const channel = body.channel ?? 'wechat';
      this.payments.checkSplitLimit(
        channel,
        BigInt(demand.budget),
        basisPoints(await setting(tx, 'platform_fee_rate')),
      );
      let payment = await this.payments.create(
        tx,
        this.business(demand),
        userId,
        channel,
        demand.budget,
        new Date(Math.min(+demand.expires_at, +demand.created_at + paymentMinutes * 60000)),
      );
      if (payment.channel === 'balance') {
        ({ demand, payment } = await this.prepay(tx, demand, payment, payment.payment_no, now));
      }
      return {
        ...presentDemand(demand, userId, true),
        payment: await this.payments.present(payment),
      };
    });
  }

  async paymentCallback(id: string, paymentId: string, tradeNo: string, paidAt?: Date) {
    return this.db.transaction().execute(async (tx) => {
      const demand = await this.lock(tx, id);
      const payment = await tx
        .selectFrom('payments')
        .selectAll()
        .where('id', '=', paymentId)
        .where('biz_type', '=', 'demand')
        .where('biz_id', '=', id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (payment.status === 'succeeded') {
        if (payment.channel_trade_no !== tradeNo) throw new ApiError(40901, '支付流水冲突');
      } else {
        const now = new Date();
        const business = this.business(demand);
        if (
          paidAt &&
          (demand.status !== 'pending_payment' ||
            payment.status !== 'created' ||
            !payment.expires_at ||
            paidAt > payment.expires_at ||
            demand.expires_at <= now)
        ) {
          const captured = await this.payments.succeed(
            tx,
            payment,
            business,
            tradeNo,
            paidAt,
            true,
          );
          await this.payments.refund(
            tx,
            captured,
            business,
            BigInt(captured.amount),
            '已关闭或超时的预付',
          );
          if (demand.status === 'pending_payment')
            await this.states.transition(tx, demand, 'closed', '预付超时');
        } else {
          await this.prepay(tx, demand, payment, tradeNo, paidAt ?? now);
        }
      }
      return { payment_id: payment.id, payment_no: payment.payment_no, status: 'succeeded' };
    });
  }

  choose(user: string, id: string, appId: string) {
    return this.db.transaction().execute(async (tx) => {
      const demand = await this.owned(tx, id, user);
      this.ensureOpen(demand);
      const application = await tx
        .selectFrom('demand_applications')
        .selectAll()
        .where('id', '=', appId)
        .where('demand_id', '=', id)
        .where('status', '=', 'applied')
        .executeTakeFirst();
      if (!application) throw new ApiError(40001, '报名记录不可用');
      for (const person of [user, application.expert_id].sort(
        (a, b) => a.length - b.length || a.localeCompare(b),
      )) {
        await this.lockActiveUser(tx, person);
      }
      await allowInteraction(tx, user, application.expert_id);
      await this.requireExpert(tx, application.expert_id, demand.category_id);
      const payment = await this.settled(tx, demand);
      await this.payments.recipient(tx, payment.channel as PaymentChannel, application.expert_id);
      const now = new Date();
      const fee = basisPoints(await setting(tx, 'platform_fee_rate'));
      this.payments.checkSplitLimit(payment.channel as PaymentChannel, BigInt(payment.amount), fee);
      const order = await tx
        .insertInto('orders')
        .values({
          order_no: `o_${randomUUID().replaceAll('-', '')}`,
          source: 'demand',
          demand_id: id,
          buyer_id: user,
          buyer_anonymous: demand.is_anonymous,
          expert_id: application.expert_id,
          service_mode: demand.service_mode,
          unit_price: payment.amount,
          total_amount: payment.amount,
          service_start_at: demand.meeting_time,
          service_address: demand.address,
          service_location: demand.location,
          platform_fee_rate: `${fee / 10000n}.${(fee % 10000n).toString().padStart(4, '0')}`,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.orders.initial(tx, order, user);
      const paid = await this.orders.transition(tx, order, 'paid', {
        patch: { paid_at: payment.paid_at },
      });
      const accepted = await this.orders.transition(tx, paid, 'accepted', {
        actorId: application.expert_id,
        patch: { accepted_at: now },
      });
      await tx
        .updateTable('demand_applications')
        .set({ status: 'chosen' })
        .where('id', '=', appId)
        .where('status', '=', 'applied')
        .execute();
      await tx
        .updateTable('demand_applications')
        .set({ status: 'rejected' })
        .where('demand_id', '=', id)
        .where('status', '=', 'applied')
        .execute();
      await this.states.transition(tx, demand, 'chosen');
      return {
        id,
        status: 'chosen',
        application_id: appId,
        order_id: accepted.id,
        order_status: accepted.status,
        total_amount: centsForResponse(accepted.total_amount),
      };
    });
  }

  pendingPayment(userId: string, id: string) {
    return this.db.transaction().execute(async (tx) => {
      const demand = await this.owned(tx, id, userId);
      const minutes = await integerSetting(tx, 'order_payment_timeout_minutes', 15);
      const now = Date.now();
      if (
        demand.status !== 'pending_payment' ||
        +demand.expires_at <= now ||
        +demand.created_at + minutes * 60000 <= now
      ) {
        throw new ApiError(40901, '需求已支付或预付已超时');
      }
      const payment = await tx
        .selectFrom('payments')
        .selectAll()
        .where('biz_type', '=', 'demand')
        .where('biz_id', '=', id)
        .where('status', '=', 'created')
        .where('user_id', '=', userId)
        .where('amount', '=', demand.budget)
        .executeTakeFirst();
      if (!payment) throw new ApiError(40901, '需求没有待支付记录');
      return this.payments.present(payment);
    });
  }

  async completeLinked(tx: Transaction<DB>, order: Order) {
    if (order.source !== 'demand' || !order.demand_id) return;
    const demand = await this.lock(tx, order.demand_id);
    await this.states.transition(tx, demand, 'completed');
  }

  close(user: string, id: string, reason?: string) {
    return this.db
      .transaction()
      .execute(async (tx) =>
        this.finalize(tx, await this.owned(tx, id, user), 'closed', reason?.trim() || '发布人关闭'),
      );
  }

  async sweep(now = new Date()) {
    const minutes = await integerSetting(this.db, 'order_payment_timeout_minutes', 15);
    const unpaid = new Date(+now - minutes * 60000);
    const due = await this.db
      .selectFrom('demands')
      .select('id')
      .where((eb) =>
        eb.or([
          eb.and([
            eb('status', '=', 'pending_payment'),
            eb.or([eb('created_at', '<=', unpaid), eb('expires_at', '<=', now)]),
          ]),
          eb.and([eb('status', '=', 'open'), eb('expires_at', '<=', now)]),
        ]),
      )
      .orderBy('id')
      .limit(100)
      .execute();
    let count = 0;
    for (const item of due) {
      count += await this.db.transaction().execute(async (tx) => {
        const row = await this.lock(tx, item.id);
        if (
          row.status === 'pending_payment' &&
          (row.created_at <= unpaid || row.expires_at <= now)
        ) {
          await this.finalize(tx, row, 'closed', '预付超时');
          return 1;
        }
        if (row.status === 'open' && row.expires_at <= now) {
          await this.finalize(tx, row, 'expired', '需求到期');
          return 1;
        }
        return 0;
      });
    }
    return count;
  }

  like(user: string, id: string, add: boolean) {
    return this.db.transaction().execute(async (tx) => {
      const demand = await this.lock(tx, id);
      if (add) this.ensureOpen(demand);
      await allowInteraction(tx, user, demand.publisher_id);
      const change = add
        ? await tx
            .insertInto('demand_likes')
            .values({ demand_id: id, user_id: user })
            .onConflict((c) => c.columns(['demand_id', 'user_id']).doNothing())
            .returning('demand_id')
            .executeTakeFirst()
        : await tx
            .deleteFrom('demand_likes')
            .where('demand_id', '=', id)
            .where('user_id', '=', user)
            .returning('demand_id')
            .executeTakeFirst();
      if (!change) return { liked: add, like_count: demand.like_count };
      const updated = await tx
        .updateTable('demands')
        .set((eb) => ({ like_count: eb('like_count', '+', add ? 1 : -1) }))
        .where('id', '=', id)
        .returning('like_count')
        .executeTakeFirstOrThrow();
      return { liked: add, like_count: updated.like_count };
    });
  }

  async apply(user: string, id: string, body: ApplyDemandDto) {
    const result = await this.db.transaction().execute(async (tx) => {
      const demand = await this.lock(tx, id);
      this.ensureOpen(demand);
      if (demand.publisher_id === user) throw new ApiError(40302, '不能报名自己的需求');
      await this.lockActiveUser(tx, user);
      await allowInteraction(tx, user, demand.publisher_id);
      await this.requireExpert(tx, user, demand.category_id);
      const message = body.message?.trim();
      if (message) {
        const pending = await this.audit.submission(
          tx,
          { scope: 'apply_demand', user, target: id },
          'text',
          message,
        );
        if (pending) return pending;
      }
      const values = {
        message,
        quote: body.quote === undefined || body.quote === null ? null : String(body.quote),
      };
      const application = await tx
        .insertInto('demand_applications')
        .values({ demand_id: id, expert_id: user, ...values })
        .onConflict((c) =>
          c
            .columns(['demand_id', 'expert_id'])
            .doUpdateSet({ ...values, status: 'applied', created_at: new Date() })
            .where('demand_applications.status', '=', 'withdrawn'),
        )
        .returningAll()
        .executeTakeFirst();
      if (!application) throw new ApiError(40901, '你已有报名记录');
      await tx
        .updateTable('demands')
        .set((eb) => ({ apply_count: eb('apply_count', '+', 1) }))
        .where('id', '=', id)
        .execute();
      await enqueuePush(
        tx,
        `demand-application:${application.id}:${application.created_at.toISOString()}`,
        demand.publisher_id,
        'demand_application',
      );
      return presentApplication(application);
    });
    if (result instanceof ApiError) throw result;
    return result;
  }

  withdraw(user: string, id: string) {
    return this.db.transaction().execute(async (tx) => {
      const demand = await this.lock(tx, id);
      this.ensureOpen(demand);
      const application = await tx
        .updateTable('demand_applications')
        .set({ status: 'withdrawn' })
        .where('demand_id', '=', id)
        .where('expert_id', '=', user)
        .where('status', '=', 'applied')
        .returningAll()
        .executeTakeFirst();
      if (!application) throw new ApiError(40901, '没有可撤回的报名');
      await tx
        .updateTable('demands')
        .set((eb) => ({ apply_count: eb('apply_count', '-', 1) }))
        .where('id', '=', id)
        .execute();
      return presentApplication(application);
    });
  }

  private async prepay(
    tx: Transaction<DB>,
    demand: Demand,
    payment: Payment,
    tradeNo: string,
    now: Date,
  ) {
    assertDemandTransition(demand.status, 'open');
    const minutes = await integerSetting(tx, 'order_payment_timeout_minutes', 15);
    if (
      +demand.created_at + minutes * 60000 <= +now ||
      demand.expires_at <= now ||
      payment.amount !== demand.budget ||
      payment.user_id !== demand.publisher_id
    )
      throw new ApiError(40901, '预付已超时或金额不一致');
    const saved = await this.payments.succeed(tx, payment, this.business(demand), tradeNo, now);
    return { demand: await this.states.transition(tx, demand, 'open'), payment: saved };
  }

  private async finalize(
    tx: Transaction<DB>,
    demand: Demand,
    to: 'closed' | 'expired',
    reason: string,
  ) {
    assertDemandTransition(demand.status, to);
    let amount = 0n;
    if (demand.status === 'open') {
      const payment = await this.settled(tx, demand);
      await this.payments.refund(
        tx,
        payment,
        this.business(demand),
        BigInt(payment.amount),
        reason,
      );
      amount = BigInt(payment.amount);
    } else {
      await this.payments.closeCreated(tx, this.business(demand));
    }
    const next = await this.states.transition(tx, demand, to, reason);
    return {
      ...presentDemand(next, demand.publisher_id, true),
      refund_amount: centsForResponse(amount.toString()),
    };
  }

  private async settled(tx: Transaction<DB>, demand: Demand) {
    const payment = await tx
      .selectFrom('payments')
      .selectAll()
      .where('biz_type', '=', 'demand')
      .where('biz_id', '=', demand.id)
      .where('status', '=', 'succeeded')
      .forUpdate()
      .executeTakeFirst();
    if (!payment || payment.amount !== demand.budget || payment.user_id !== demand.publisher_id)
      throw new ApiError(40901, '需求没有有效预付款');
    return payment;
  }

  private async owned(tx: Transaction<DB>, id: string, user: string) {
    const demand = await this.lock(tx, id);
    if (demand.publisher_id !== user) throw new ApiError(40302, '无权管理该需求');
    return demand;
  }

  private async lock(tx: Transaction<DB>, id: string) {
    const result = await tx
      .selectFrom('demands')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!result) throw new ApiError(40001, '需求不存在');
    return result;
  }

  private ensureOpen(demand: Demand) {
    if (demand.status !== 'open' || demand.expires_at <= new Date())
      throw new ApiError(40901, '需求已停止报名');
  }

  private async lockActiveUser(tx: Transaction<DB>, user: string) {
    const row = await tx
      .selectFrom('users')
      .select('city_code')
      .where('id', '=', user)
      .where('status', '=', 'active')
      .where('role', '=', 'user')
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new ApiError(40302, '账号当前无法操作需求');
    return row;
  }

  private async requireVerified(tx: Transaction<DB>, user: string) {
    const identity = await tx
      .selectFrom('identity_verifications')
      .select('id')
      .where('user_id', '=', user)
      .where('status', '=', 'passed')
      .executeTakeFirst();
    if (!identity) throw new ApiError(40301, '请先完成实名认证');
  }

  private async requireExpert(tx: Transaction<DB>, user: string, categoryId: number) {
    await this.requireVerified(tx, user);
    const expert = await tx
      .selectFrom('users')
      .select('id')
      .where('id', '=', user)
      .where('is_expert', '=', true)
      .executeTakeFirst();
    if (!expert) throw new ApiError(40302, '只有达人可以报名');
    const category = await tx
      .selectFrom('skill_categories')
      .select('need_qualification')
      .where('id', '=', categoryId)
      .where('is_enabled', '=', true)
      .executeTakeFirst();
    if (!category) throw new ApiError(40302, '该需求分类不可用');
    if (category.need_qualification) {
      const qualification = await tx
        .selectFrom('user_certifications')
        .select('id')
        .where('user_id', '=', user)
        .where('cert_type', '=', 'qualification')
        .where('status', '=', 'approved')
        .where((eb) =>
          eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', sql<Date>`now()`)]),
        )
        .executeTakeFirst();
      if (!qualification) throw new ApiError(40302, '此分类需要获批的资质');
    }
  }

  private business(demand: Demand) {
    return { type: 'demand' as const, id: demand.id };
  }
}
