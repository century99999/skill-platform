import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { createApp } = load('../dist/app.js') as typeof import('../src/app');
const { Database } = load('../dist/common/database.js') as typeof import('../src/common/database');
const { RedisConnection } = load('../dist/common/redis.js') as typeof import('../src/common/redis');
const { hashField, encryptField } = load(
  '../dist/common/field-crypto.js',
) as typeof import('../src/common/field-crypto');
const { LedgerService } = load('../dist/common/ledger.js') as typeof import('../src/common/ledger');
const { OrderStateMachine, assertTransition } = load(
  '../dist/modules/home/orders/order-state.js',
) as typeof import('../src/modules/home/orders/order-state');
const { OrdersService } = load(
  '../dist/modules/home/orders/orders.service.js',
) as typeof import('../src/modules/home/orders/orders.service');
const { WalletService } = load(
  '../dist/modules/mine/wallet/wallet.service.js',
) as typeof import('../src/modules/mine/wallet/wallet.service');
const { ExternalFunds } = load(
  '../dist/modules/home/external-funds.js',
) as typeof import('../src/modules/home/external-funds');
const { PaymentGateway } = load(
  '../dist/providers/payment.provider.js',
) as typeof import('../src/providers/payment.provider');
const root = '/api/v1';
type Session = { user_id: string; access_token: string };

describe('M4 order transitions', () => {
  const allowed = [
    ['pending_payment', 'paid'],
    ['pending_payment', 'cancelled'],
    ['paid', 'accepted'],
    ['paid', 'refunded'],
    ['paid', 'disputed'],
    ['accepted', 'in_service'],
    ['accepted', 'refunding'],
    ['accepted', 'disputed'],
    ['in_service', 'pending_confirm'],
    ['in_service', 'disputed'],
    ['pending_confirm', 'completed'],
    ['pending_confirm', 'disputed'],
    ['refunding', 'refunded'],
    ['disputed', 'completed'],
    ['disputed', 'refunded'],
  ] as const;
  const denied = [
    ['pending_payment', 'accepted'],
    ['paid', 'completed'],
    ['accepted', 'pending_confirm'],
    ['in_service', 'cancelled'],
    ['pending_confirm', 'paid'],
    ['completed', 'paid'],
    ['cancelled', 'paid'],
    ['refunded', 'accepted'],
  ] as const;

  it.each(allowed)('allows %s to %s', (from, to) => {
    expect(() => assertTransition(from, to)).not.toThrow();
  });
  it.each(denied)('rejects %s to %s', (from, to) => {
    expect(() => assertTransition(from, to)).toThrow(expect.objectContaining({ code: 40901 }));
  });
});

describe('M4 Orders, Payments and Wallet', () => {
  const previousRedis = process.env.REDIS_URL;
  const previousPaymentSecret = process.env.MOCK_PAYMENT_WEBHOOK_SECRET;
  const webhookKey = randomBytes(32);
  let app: INestApplication;
  let db: InstanceType<typeof Database>;
  let ledger: InstanceType<typeof LedgerService>;
  let configCategory: number;
  const userIds: string[] = [];
  const idemKeys = new Set<string>();
  const couponTemplates: number[] = [];

  beforeAll(async () => {
    const url = new URL(previousRedis!);
    url.pathname = '/12';
    process.env.REDIS_URL = url.toString();
    process.env.MOCK_PAYMENT_WEBHOOK_SECRET = webhookKey.toString('hex');
    app = await createApp();
    await app.init();
    db = app.get(Database);
    ledger = app.get(LedgerService);
    configCategory = (
      await db
        .selectFrom('skill_categories')
        .select('id')
        .where('name', '=', '摄影服务')
        .executeTakeFirstOrThrow()
    ).id;
    const redis = app.get(RedisConnection);
    const hour = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 13);
    await redis.del(
      ...['127.0.0.1', '::1', '::ffff:127.0.0.1'].map(
        (ip) => `sms:hour:${hour}:${hashField('request-ip', ip)}`,
      ),
    );
  });

  afterAll(async () => {
    try {
      if (!db || !userIds.length) return;
      await db.transaction().execute(async (tx) => {
        const orders = tx.selectFrom('orders').select('id').where('buyer_id', 'in', userIds);
        const payments = tx.selectFrom('payments').select('id').where('user_id', 'in', userIds);
        await tx
          .deleteFrom('external_refund_notices')
          .where('payment_id', 'in', payments)
          .execute();
        await tx
          .deleteFrom('external_payment_operations')
          .where('payment_id', 'in', payments)
          .execute();
        await tx.deleteFrom('merchant_recipients').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('refunds').where('payment_id', 'in', payments).execute();
        await tx.deleteFrom('payments').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('reviews').where('order_id', 'in', orders).execute();
        await tx.deleteFrom('disputes').where('order_id', 'in', orders).execute();
        await tx.deleteFrom('order_sos_events').where('order_id', 'in', orders).execute();
        await tx.deleteFrom('order_events').where('order_id', 'in', orders).execute();
        await tx.deleteFrom('user_coupons').where('user_id', 'in', userIds).execute();
        if (couponTemplates.length)
          await tx.deleteFrom('coupon_templates').where('id', 'in', couponTemplates).execute();
        await tx.deleteFrom('platform_income_ledger').where('order_id', 'in', orders).execute();
        await tx.deleteFrom('orders').where('buyer_id', 'in', userIds).execute();
        await tx.deleteFrom('skills').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('withdrawals').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('wallet_ledger').where('user_id', 'in', userIds).execute();
        await tx
          .deleteFrom('blocks')
          .where((eb) => eb.or([eb('blocked_id', 'in', userIds), eb('blocker_id', 'in', userIds)]))
          .execute();
        await tx.deleteFrom('user_locations').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('identity_verifications').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('refresh_tokens').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('user_task_records').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('user_grades').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('user_settings').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('wallets').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('users').where('id', 'in', userIds).execute();
        if (idemKeys.size)
          await tx
            .deleteFrom('request_idempotency')
            .where('key_hash', 'in', [...idemKeys])
            .execute();
      });
    } finally {
      if (previousRedis === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previousRedis;
      if (previousPaymentSecret === undefined) delete process.env.MOCK_PAYMENT_WEBHOOK_SECRET;
      else process.env.MOCK_PAYMENT_WEBHOOK_SECRET = previousPaymentSecret;
      await app?.close();
    }
  });

  const api = () => request(app.getHttpServer());
  const auth = (actor: Session) => `Bearer ${actor.access_token}`;

  async function register(verified: boolean) {
    const phone = `199${randomInt(10000000, 100000000)}`;
    await api().post(`${root}/auth/sms-code`).send({ phone, scene: 'login' }).expect(200);
    const response = await api()
      .post(`${root}/auth/login/sms`)
      .send({ phone, code: '123456' })
      .expect(200);
    const user = response.body.data as Session;
    userIds.push(user.user_id);
    if (verified) {
      const opaque = `m4-test-${randomUUID()}`;
      await db
        .insertInto('identity_verifications')
        .values({
          user_id: user.user_id,
          provider: 'tencent_faceid',
          biz_token: opaque,
          status: 'passed',
          id_card_enc: encryptField(opaque),
          id_card_hash: hashField('id-card', opaque),
          real_name_enc: encryptField('交易测试账号'),
          verified_at: new Date(),
        })
        .execute();
    }
    return user;
  }

  async function fixture(price = 1999, verifiedBuyer = false, modes = ['online']) {
    const [buyer, expert] = await Promise.all([register(verifiedBuyer), register(true)]);
    const skill = await db
      .insertInto('skills')
      .values({
        user_id: expert.user_id,
        category_id: configCategory,
        status: 'online',
        title: '交易测试技能',
        description: '用于集成测试',
        price,
        price_unit: 'hour',
        service_modes: modes,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { buyer, expert, skill: skill.id };
  }

  function incoming(skill: string, overrides: Record<string, unknown> = {}) {
    return {
      skill_id: skill,
      quantity: 1,
      service_mode: 'online',
      service_start_at: new Date(Date.now() + 2 * 3600000).toISOString(),
      ...overrides,
    };
  }

  function idem(user: Session, route: string, scope: string, body: unknown, key = randomUUID()) {
    idemKeys.add(hashField('idempotency-key', JSON.stringify([user.user_id, scope, key])));
    return api()
      .post(`${root}${route}`)
      .set('Authorization', auth(user))
      .set('Idempotency-Key', key)
      .send(body);
  }

  async function place(user: Session, body: ReturnType<typeof incoming>) {
    const result = await idem(user, '/orders', 'create:order', body).expect(201);
    return result.body.data as { id: string; order_no: string };
  }

  function pay(user: Session, orderId: string, channel: string) {
    return idem(user, `/orders/${orderId}/pay`, `pay:order:${orderId}`, { channel });
  }

  function orderAction(user: Session, id: string, action: string, payload: object = {}) {
    return api()
      .post(`${root}/orders/${id}/${action}`)
      .set('Authorization', auth(user))
      .send(payload);
  }

  async function seedBalance(user: Session, amount: bigint) {
    await db.transaction().execute((tx) =>
      ledger.post(tx, {
        userId: user.user_id,
        account: 'balance',
        change: amount,
        purpose: 'admin_adjust',
        bizType: 'test_credit',
        bizId: user.user_id,
      }),
    );
  }

  function notice(paymentNo: string, tradeNo: string, valid = true) {
    const raw = JSON.stringify({ payment_no: paymentNo, trade_no: tradeNo });
    const signature = valid
      ? createHmac('sha256', webhookKey).update(raw).digest('hex')
      : '0'.repeat(64);
    return api()
      .post(`${root}/payments/notify/wechat`)
      .set('Content-Type', 'application/json')
      .set('X-Payment-Signature', signature)
      .send(raw);
  }

  it('isolates order actions, wallet balances, ledger and withdrawal history between users', async () => {
    const { buyer, skill } = await fixture(1999, true);
    const outsider = await register(true);
    await seedBalance(buyer, 20000n);
    const order = await place(buyer, incoming(skill));
    const withdrawal = await idem(buyer, '/me/withdrawals', 'create:withdrawal', {
      amount: 5000,
      channel: 'bank',
      account_info: { name: '隔离测试账户', account: 'fixture-only' },
    }).expect(201);
    await api().get(`${root}/orders/${order.id}`).set('Authorization', auth(outsider)).expect(403);
    await pay(outsider, order.id, 'balance').expect(403);
    await orderAction(outsider, order.id, 'cancel', { reason: '跨账户测试' }).expect(403);
    await orderAction(outsider, order.id, 'accept').expect(403);
    await api()
      .delete(`${root}/orders/${order.id}`)
      .set('Authorization', auth(outsider))
      .expect(403);
    for (const route of ['orders', 'me/wallet', 'me/wallet/ledger', 'me/withdrawals']) {
      const own = await api().get(`${root}/${route}`).set('Authorization', auth(buyer)).expect(200);
      const other = await api()
        .get(`${root}/${route}`)
        .set('Authorization', auth(outsider))
        .expect(200);
      expect(other.body.data).not.toEqual(own.body.data);
      const forced = await api()
        .get(`${root}/${route}`)
        .query({ user_id: buyer.user_id })
        .set('Authorization', auth(outsider))
        .expect(200);
      expect(forced.body.data).toEqual(other.body.data);
    }
    expect(withdrawal.body.data.status).toBe('reviewing');
    const forcedWithdrawal = await idem(outsider, '/me/withdrawals', 'create:withdrawal', {
      amount: 5000,
      channel: 'bank',
      account_info: { name: '隔离测试', account: 'fixture-only' },
      user_id: buyer.user_id,
    }).expect(422);
    expect(forcedWithdrawal.body.code).toBe(46001);
  });

  it('rejects SQL injection strings and invalid amount, quantity, enum and text boundaries', async () => {
    const { buyer, skill } = await fixture(1999, true);
    for (const input of [
      { quantity: -1 },
      { quantity: 9007199254740992 },
      { service_mode: 'unknown' },
      { skill_id: '0 OR 1=1' },
    ])
      await idem(buyer, '/orders', 'create:order', incoming(skill, input)).expect(400);
    await api()
      .get(`${root}/orders/9223372036854775808`)
      .set('Authorization', auth(buyer))
      .expect(400);
    const order = await place(buyer, incoming(skill));
    await orderAction(buyer, order.id, 'cancel', { reason: '长'.repeat(10000) }).expect(400);
    await pay(buyer, order.id, 'invalid-channel').expect(400);
    for (const amount of [-100, 9007199254740992]) {
      await idem(buyer, '/me/withdrawals', 'create:withdrawal', {
        amount,
        channel: 'bank',
        account_info: { name: '范围测试', account: 'fixture-only' },
      }).expect(400);
    }
  });

  it('locks server-derived quote and coupon, and matches order idempotency across requests', async () => {
    const { buyer, skill } = await fixture(3600);
    const template = await db
      .insertInto('coupon_templates')
      .values({
        name: '测试满减',
        coupon_type: 'fixed',
        value: 200,
        min_amount: 3000,
        valid_days: 7,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    couponTemplates.push(template.id);
    const coupon = await db
      .insertInto('user_coupons')
      .values({
        user_id: buyer.user_id,
        template_id: template.id,
        expires_at: new Date(Date.now() + 3600000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const body = incoming(skill, { quantity: 2, coupon_id: coupon.id, total_amount: 1 });
    const quote = await api()
      .post(`${root}/orders/quote`)
      .set('Authorization', auth(buyer))
      .send(body)
      .expect(200);
    expect(quote.body.data).toMatchObject({
      unit_price: 3600,
      subtotal: 7200,
      coupon_discount: 200,
      total_amount: 7000,
      platform_fee_rate: '0.2000',
    });
    await api().post(`${root}/orders`).set('Authorization', auth(buyer)).send(body).expect(400);
    const key = randomUUID();
    const two = await Promise.all([
      idem(buyer, '/orders', 'create:order', body, key).expect(201),
      idem(buyer, '/orders', 'create:order', body, key).expect(201),
    ]);
    expect(two[0].body.data).toEqual(two[1].body.data);
    expect(two[0].body.data).toMatchObject({ total_amount: 7000 });
    await idem(buyer, '/orders', 'create:order', { ...body, quantity: 1 }, key).expect(409);
    await db.updateTable('skills').set({ price: 8900 }).where('id', '=', skill).execute();
    const locked = await db
      .selectFrom('user_coupons')
      .select(['status', 'order_id'])
      .where('id', '=', coupon.id)
      .executeTakeFirst();
    expect(locked).toEqual({ status: 'locked', order_id: two[0].body.data.id });
    const detail = await api()
      .get(`${root}/orders/${locked!.order_id}`)
      .set('Authorization', auth(buyer))
      .expect(200);
    expect(detail.body.data).toMatchObject({ unit_price: 3600, total_amount: 7000 });
  });

  it('processes ten signed payment callbacks once and settles one confirmation against a racing cancellation', async () => {
    const { buyer, expert, skill } = await fixture();
    const order = await place(buyer, incoming(skill, { quantity: 3 }));
    const payment = await pay(buyer, order.id, 'wechat').expect(200);
    const paymentNo = payment.body.data.payment_no as string;
    const tradeNo = `test-${randomUUID()}`;
    await notice(paymentNo, tradeNo, false).expect(401);
    const callbacks = await Promise.all(
      Array.from({ length: 10 }, () => notice(paymentNo, tradeNo).expect(200)),
    );
    expect(callbacks.every((result) => result.body.data.status === 'succeeded')).toBe(true);
    const recorded = await db
      .selectFrom('payments')
      .select('id')
      .where('biz_type', '=', 'order')
      .where('biz_id', '=', order.id)
      .where('status', '=', 'succeeded')
      .execute();
    expect(recorded).toHaveLength(1);
    const paidEvents = await db
      .selectFrom('order_events')
      .select('id')
      .where('order_id', '=', order.id)
      .where('to_status', '=', 'paid')
      .execute();
    expect(paidEvents).toHaveLength(1);

    await orderAction(expert, order.id, 'accept').expect(200);
    await orderAction(expert, order.id, 'checkin').expect(200);
    await orderAction(expert, order.id, 'finish').expect(200);
    const stale = await db
      .selectFrom('orders')
      .selectAll()
      .where('id', '=', order.id)
      .executeTakeFirstOrThrow();
    const attempts = await Promise.all([
      orderAction(buyer, order.id, 'confirm'),
      orderAction(buyer, order.id, 'cancel'),
    ]);
    expect(attempts.map(({ status }) => status).sort()).toEqual([200, 409]);
    const completed = attempts.find(({ status }) => status === 200)!.body.data;
    expect(completed).toMatchObject({
      status: 'completed',
      total_amount: 5997,
      platform_fee: 1199,
      expert_income: 4798,
    });
    await expect(
      db
        .transaction()
        .execute((tx) => app.get(OrderStateMachine).transition(tx, stale, 'completed')),
    ).rejects.toMatchObject({ code: 40901 });
    const wallet = await api()
      .get(`${root}/me/wallet`)
      .set('Authorization', auth(expert))
      .expect(200);
    expect(wallet.body.data.balance).toBe(4798);
    const income = await db
      .selectFrom('wallet_ledger')
      .select('change')
      .where('biz_id', '=', order.id)
      .where('purpose', '=', 'order_income')
      .execute();
    expect(income).toEqual([{ change: '4798' }]);

    const review = await orderAction(buyer, order.id, 'review', {
      rating: 5,
      content: '指导清晰',
    }).expect(201);
    await api()
      .post(`${root}/reviews/${review.body.data.id}/reply`)
      .set('Authorization', auth(expert))
      .send({ content: '谢谢反馈' })
      .expect(200);
    const detail = await api()
      .get(`${root}/orders/${order.id}`)
      .set('Authorization', auth(buyer))
      .expect(200);
    expect(detail.body.data.events.map((event: { to_status: string }) => event.to_status)).toEqual([
      'pending_payment',
      'paid',
      'accepted',
      'in_service',
      'pending_confirm',
      'completed',
    ]);
    expect(detail.body.data.review).toMatchObject({ rating: 5, reply: '谢谢反馈' });
    await api().delete(`${root}/orders/${order.id}`).set('Authorization', auth(buyer)).expect(200);
    const mine = await api().get(`${root}/orders`).set('Authorization', auth(buyer)).expect(200);
    expect(mine.body.data.items).toHaveLength(0);
    await api().get(`${root}/orders/${order.id}`).set('Authorization', auth(expert)).expect(200);
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('refunds integer amounts for balance cancellation and credits the service provider once', async () => {
    const { buyer, expert, skill } = await fixture(3333);
    await seedBalance(buyer, 10000n);
    const first = await place(buyer, incoming(skill));
    await pay(buyer, first.id, 'balance').expect(200);
    await orderAction(expert, first.id, 'accept').expect(200);
    const cancelled = await orderAction(buyer, first.id, 'cancel', { reason: '测试取消' }).expect(
      200,
    );
    expect(cancelled.body.data).toMatchObject({
      status: 'refunded',
      expert_income: 667,
      platform_fee: 0,
    });
    const refund = await db
      .selectFrom('refunds')
      .select(['amount', 'status'])
      .where('refund_no', '=', `r_order_${first.id}`)
      .executeTakeFirstOrThrow();
    expect(refund).toEqual({ amount: '2666', status: 'succeeded' });
    const after = await api()
      .get(`${root}/me/wallet`)
      .set('Authorization', auth(buyer))
      .expect(200);
    expect(after.body.data.balance).toBe(9333);

    const rejected = await place(buyer, incoming(skill));
    await pay(buyer, rejected.id, 'balance').expect(200);
    const full = await orderAction(expert, rejected.id, 'reject').expect(200);
    expect(full.body.data.status).toBe('refunded');
    const secondRefund = await db
      .selectFrom('refunds')
      .select('amount')
      .where('refund_no', '=', `r_order_${rejected.id}`)
      .executeTakeFirstOrThrow();
    expect(secondRefund.amount).toBe('3333');
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('freezes, releases and deducts withdrawals with idempotent postings and encrypted account details', async () => {
    const user = await register(true);
    await seedBalance(user, 20000n);
    const body = {
      amount: 5000,
      channel: 'bank',
      account_info: { name: '测试账户', account: 'fixture-bank' },
    };
    const key = randomUUID();
    const first = await idem(user, '/me/withdrawals', 'create:withdrawal', body, key).expect(201);
    const repeated = await idem(user, '/me/withdrawals', 'create:withdrawal', body, key).expect(
      201,
    );
    expect(repeated.body.data).toEqual(first.body.data);
    expect(first.body.data).toMatchObject({
      amount: 5000,
      service_charge: 30,
      actual_amount: 4970,
      status: 'reviewing',
    });
    const row = await db
      .selectFrom('withdrawals')
      .select(['account_info_enc', 'account_info_hash'])
      .where('id', '=', first.body.data.id)
      .executeTakeFirstOrThrow();
    expect(row.account_info_enc.startsWith('v1.') && Boolean(row.account_info_hash)).toBe(true);
    expect(row.account_info_enc.includes('fixture-bank')).toBe(false);

    const service = app.get(WalletService);
    await service.changeStatus(first.body.data.id, 'rejected', undefined, '测试拒绝');
    const restored = await service.wallet(user.user_id);
    expect(restored).toMatchObject({ balance: 20000, frozen: 0 });
    const second = await idem(user, '/me/withdrawals', 'create:withdrawal', body).expect(201);
    await service.changeStatus(second.body.data.id, 'approved');
    await service.changeStatus(second.body.data.id, 'paying');
    await service.changeStatus(second.body.data.id, 'succeeded');
    await service.changeStatus(second.body.data.id, 'succeeded');
    expect(await service.wallet(user.user_id)).toMatchObject({ balance: 15000, frozen: 0 });
    const history = await api()
      .get(`${root}/me/withdrawals`)
      .set('Authorization', auth(user))
      .expect(200);
    expect(history.body.data.items).toHaveLength(2);
    const statement = await api()
      .get(`${root}/me/wallet/ledger`)
      .set('Authorization', auth(user))
      .expect(200);
    expect(statement.body.data.items).toContainEqual(
      expect.objectContaining({ purpose: 'withdraw_success', change: -5000 }),
    );
    const outsider = await register(false);
    const denied = await idem(outsider, '/me/withdrawals', 'create:withdrawal', body).expect(403);
    expect(denied.body.code).toBe(40301);
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('closes old payment drafts, refunds unaccepted orders and confirms completed service from the jobs', async () => {
    const { buyer, expert, skill } = await fixture(3200);
    await seedBalance(buyer, 20000n);
    const unpaid = await place(buyer, incoming(skill));
    await pay(buyer, unpaid.id, 'wechat').expect(200);
    const rejected = await place(buyer, incoming(skill));
    await pay(buyer, rejected.id, 'balance').expect(200);
    const confirm = await place(buyer, incoming(skill));
    await pay(buyer, confirm.id, 'balance').expect(200);
    await orderAction(expert, confirm.id, 'accept').expect(200);
    await orderAction(expert, confirm.id, 'checkin').expect(200);
    await orderAction(expert, confirm.id, 'finish').expect(200);

    const old = new Date('1999-01-01T00:00:00Z');
    const now = new Date('2000-01-01T00:00:00Z');
    await db.updateTable('orders').set({ created_at: old }).where('id', '=', unpaid.id).execute();
    await db.updateTable('orders').set({ paid_at: old }).where('id', '=', rejected.id).execute();
    await db.updateTable('orders').set({ finished_at: old }).where('id', '=', confirm.id).execute();
    const job = app.get(OrdersService);
    expect(await job.sweepTimeouts(now)).toBe(2);
    expect(await job.autoConfirm(now)).toBe(1);
    expect(await job.sweepTimeouts(now)).toBe(0);
    expect(await job.autoConfirm(now)).toBe(0);
    const rows = await db
      .selectFrom('orders')
      .select(['id', 'status'])
      .where('id', 'in', [unpaid.id, rejected.id, confirm.id])
      .execute();
    const map = Object.fromEntries(rows.map(({ id, status }) => [id, status]));
    expect(map).toEqual({
      [unpaid.id]: 'cancelled',
      [rejected.id]: 'refunded',
      [confirm.id]: 'completed',
    });
    const closed = await db
      .selectFrom('payments')
      .select('status')
      .where('biz_id', '=', unpaid.id)
      .where('biz_type', '=', 'order')
      .executeTakeFirst();
    expect(closed?.status).toBe('closed');
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('enforces offline identity, supports SOS and leaves disputed settlement frozen', async () => {
    const { buyer, expert, skill } = await fixture(2200, false, ['at_store']);
    const form = incoming(skill, { service_mode: 'at_store' });
    const notVerified = await idem(buyer, '/orders', 'create:order', form).expect(403);
    expect(notVerified.body.code).toBe(40301);
    const customer = await register(true);
    await seedBalance(customer, 9000n);
    const order = await place(customer, form);
    await pay(customer, order.id, 'balance').expect(200);
    await orderAction(expert, order.id, 'accept').expect(200);
    await orderAction(expert, order.id, 'checkin').expect(400);
    await orderAction(expert, order.id, 'checkin', { lat: 31.23, lng: 121.47 }).expect(200);
    await api()
      .post(`${root}/orders/sos`)
      .set('Authorization', auth(customer))
      .send({
        order_no: order.order_no,
        lat: 31.23,
        lng: 121.47,
      })
      .expect(200);
    const disputed = await orderAction(customer, order.id, 'dispute', {
      reason: '集成测试争议',
    }).expect(200);
    expect(disputed.body.data).toMatchObject({
      status: 'disputed',
      dispute: { status: 'open' },
      expert_income: 0,
    });
    await orderAction(expert, order.id, 'finish').expect(409);
    const wallet = await api()
      .get(`${root}/me/wallet`)
      .set('Authorization', auth(expert))
      .expect(200);
    expect(wallet.body.data.balance).toBe(0);
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('keeps an out-of-order refund and processes it exactly once after a verified payment', async () => {
    const { buyer, expert, skill } = await fixture(2200);
    const order = await place(buyer, incoming(skill));
    const gateway = app.get(PaymentGateway);
    const original = gateway.provider;
    const decodeNotice = vi.fn();
    const attemptRefund = vi.fn();
    const transport = { decodeNotice, queryRefund: attemptRefund };
    const provider = {
      ...original,
      mock: false,
      wechat: transport,
      create: vi.fn(async () => ({ prepayid: 'fixture' })),
    };
    Object.defineProperty(gateway, 'provider', { value: provider });
    const splitLimit = process.env.WECHAT_PAY_MAX_SPLIT_BPS;
    process.env.WECHAT_PAY_MAX_SPLIT_BPS = '10000';
    await db
      .insertInto('merchant_recipients')
      .values({
        user_id: expert.user_id,
        channel: 'wechat',
        account_type: 'MERCHANT_ID',
        account_enc: encryptField('1900010001'),
        validated_at: new Date(),
      })
      .execute();
    try {
      const result = await pay(buyer, order.id, 'wechat').expect(200);
      const no = result.body.data.payment_no as string;
      const requestNotice = () =>
        api().post(`${root}/payments/wechat/notify`).send({ fixture: true });
      const payment = {
        kind: 'payment',
        paymentNo: no,
        transactionId: 'fixture-verified-transaction',
        total: 2200n,
        paidAt: new Date(),
      };
      decodeNotice.mockReturnValue({
        ...payment,
        kind: 'refund',
        refundNo: `r_order_${order.id}`,
        refundId: 'fixture-verified-refund',
        refund: 2200n,
        state: 'succeeded',
      });
      await requestNotice().expect(204);
      await requestNotice().expect(204);
      expect(
        await db
          .selectFrom('external_refund_notices')
          .selectAll()
          .where('refund_no', '=', `r_order_${order.id}`)
          .execute(),
      ).toHaveLength(1);
      decodeNotice.mockReturnValue({ ...payment, total: 2199n });
      await requestNotice().expect(409);
      decodeNotice.mockReturnValue(payment);
      await requestNotice().expect(204);
      await requestNotice().expect(204);

      const cancelled = await orderAction(buyer, order.id, 'cancel').expect(200);
      expect(cancelled.body.data.status).toBe('refunding');
      expect(await ledger.reconcileOrders(order.id)).toMatchObject([
        { paid: '2200', held: '2200', refunded: '0', consistent: true },
      ]);
      await app.get(ExternalFunds).runDue();
      await app.get(ExternalFunds).runDue();
      expect(attemptRefund).not.toHaveBeenCalled();
      expect(await ledger.reconcileOrders(order.id)).toMatchObject([
        {
          status: 'refunded',
          paid: '2200',
          held: '0',
          refunded: '2200',
          consistent: true,
        },
      ]);
    } finally {
      Object.defineProperty(gateway, 'provider', { value: original });
      if (splitLimit === undefined) delete process.env.WECHAT_PAY_MAX_SPLIT_BPS;
      else process.env.WECHAT_PAY_MAX_SPLIT_BPS = splitLimit;
    }
  });

  it('publishes order, payment and wallet operations and omits the simulated callback in test mode', async () => {
    const spec = await api().get('/api/docs-json').expect(200);
    const operations = Object.values(spec.body.paths)
      .flatMap((entry) => Object.values(entry as Record<string, { tags?: string[] }>))
      .filter((item) => item.tags?.some((tag) => ['Orders', 'Payments', 'Wallet'].includes(tag)));
    expect(operations).toHaveLength(24);
    expect(spec.body.paths[`${root}/digital/pay`]).toHaveProperty('post');
    expect(spec.body.paths[`${root}/payments/{id}/status`]).toHaveProperty('get');
    expect(spec.body.paths[`${root}/payments/{channel}/notify`]).toHaveProperty('post');
    await api().post('/dev/payments/1/succeed').expect(404);
  });
});
