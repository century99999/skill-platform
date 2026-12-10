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
const { DemandService } = load(
  '../dist/modules/home/demands/demand.service.js',
) as typeof import('../src/modules/home/demands/demand.service');
const { DemandStateMachine, assertDemandTransition } = load(
  '../dist/modules/home/demands/demand-state.js',
) as typeof import('../src/modules/home/demands/demand-state');
const { ContentAudit } = load(
  '../dist/providers/content-audit.provider.js',
) as typeof import('../src/providers/content-audit.provider');
const root = '/api/v1';
type Session = { user_id: string; access_token: string };
const signed = (actor: Session) => `Bearer ${actor.access_token}`;

describe('M5 demand state machine', () => {
  it.each([
    ['pending_payment', 'open'],
    ['pending_payment', 'closed'],
    ['open', 'chosen'],
    ['open', 'closed'],
    ['open', 'expired'],
    ['chosen', 'completed'],
  ] as const)('allows %s to %s', (from, to) => {
    expect(() => assertDemandTransition(from, to)).not.toThrow();
  });

  it.each([
    ['pending_payment', 'chosen'],
    ['chosen', 'closed'],
    ['expired', 'open'],
  ] as const)('rejects %s to %s', (from, to) => {
    expect(() => assertDemandTransition(from, to)).toThrow(
      expect.objectContaining({ code: 40901 }),
    );
  });
});

describe('M5 demands, prepayment and privacy', () => {
  const redisUrl = process.env.REDIS_URL;
  const previousSecret = process.env.MOCK_PAYMENT_WEBHOOK_SECRET;
  const webhook = randomBytes(32);
  let app: INestApplication;
  let db: InstanceType<typeof Database>;
  let ledger: InstanceType<typeof LedgerService>;
  let category: number;
  const users: string[] = [];
  const keys = new Set<string>();

  beforeAll(async () => {
    const isolated = new URL(redisUrl!);
    isolated.pathname = '/11';
    process.env.REDIS_URL = isolated.toString();
    process.env.MOCK_PAYMENT_WEBHOOK_SECRET = webhook.toString('hex');
    app = await createApp();
    await app.init();
    db = app.get(Database);
    ledger = app.get(LedgerService);
    category = (
      await db
        .selectFrom('skill_categories')
        .select('id')
        .where('name', '=', '摄影服务')
        .executeTakeFirstOrThrow()
    ).id;
    const hour = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 13);
    await app
      .get(RedisConnection)
      .del(
        ...['127.0.0.1', '::1', '::ffff:127.0.0.1'].map(
          (ip) => `sms:hour:${hour}:${hashField('request-ip', ip)}`,
        ),
      );
  });

  afterAll(async () => {
    try {
      if (db && users.length) {
        await db.transaction().execute(async (tx) => {
          const demands = tx.selectFrom('demands').select('id').where('publisher_id', 'in', users);
          const orders = tx.selectFrom('orders').select('id').where('buyer_id', 'in', users);
          const payments = tx.selectFrom('payments').select('id').where('user_id', 'in', users);
          await tx.deleteFrom('refunds').where('payment_id', 'in', payments).execute();
          await tx.deleteFrom('payments').where('user_id', 'in', users).execute();
          await tx.deleteFrom('order_events').where('order_id', 'in', orders).execute();
          await tx.deleteFrom('platform_income_ledger').where('order_id', 'in', orders).execute();
          await tx.deleteFrom('orders').where('buyer_id', 'in', users).execute();
          await tx.deleteFrom('demand_applications').where('demand_id', 'in', demands).execute();
          await tx.deleteFrom('demand_likes').where('demand_id', 'in', demands).execute();
          await tx.deleteFrom('demands').where('publisher_id', 'in', users).execute();
          await tx.deleteFrom('wallet_ledger').where('user_id', 'in', users).execute();
          await tx.deleteFrom('identity_verifications').where('user_id', 'in', users).execute();
          await tx.deleteFrom('refresh_tokens').where('user_id', 'in', users).execute();
          await tx.deleteFrom('user_task_records').where('user_id', 'in', users).execute();
          await tx.deleteFrom('user_grades').where('user_id', 'in', users).execute();
          await tx.deleteFrom('user_settings').where('user_id', 'in', users).execute();
          await tx.deleteFrom('wallets').where('user_id', 'in', users).execute();
          await tx.deleteFrom('users').where('id', 'in', users).execute();
          if (keys.size)
            await tx
              .deleteFrom('request_idempotency')
              .where('key_hash', 'in', [...keys])
              .execute();
        });
        expect(await ledger.reconcile()).toEqual([]);
      }
    } finally {
      if (redisUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = redisUrl;
      if (previousSecret === undefined) delete process.env.MOCK_PAYMENT_WEBHOOK_SECRET;
      else process.env.MOCK_PAYMENT_WEBHOOK_SECRET = previousSecret;
      await app?.close();
    }
  });

  const api = () => request(app.getHttpServer());
  async function register(expert = false) {
    const phone = `199${randomInt(10000000, 100000000)}`;
    await api().post(`${root}/auth/sms-code`).send({ phone, scene: 'login' }).expect(200);
    const result = await api()
      .post(`${root}/auth/login/sms`)
      .send({ phone, code: '123456' })
      .expect(200);
    const user = result.body.data as Session;
    users.push(user.user_id);
    if (expert) {
      const token = `m5-fixture-${randomUUID()}`;
      await db
        .updateTable('users')
        .set({ is_expert: true })
        .where('id', '=', user.user_id)
        .execute();
      await db
        .insertInto('identity_verifications')
        .values({
          user_id: user.user_id,
          provider: 'tencent_faceid',
          biz_token: token,
          status: 'passed',
          id_card_enc: encryptField(token),
          id_card_hash: hashField('id-card', token),
          real_name_enc: encryptField('派单测试'),
          verified_at: new Date(),
        })
        .execute();
    } else {
      await db.transaction().execute((tx) =>
        ledger.post(tx, {
          userId: user.user_id,
          account: 'balance',
          change: 10000n,
          purpose: 'admin_adjust',
          bizType: 'm5_fixture',
          bizId: user.user_id,
        }),
      );
    }
    return user;
  }

  it('keeps suspicious anonymous demand text for review and charges only after approved retry', async () => {
    const user = await register();
    const key = randomUUID();
    keys.add(hashField('idempotency-key', JSON.stringify([user.user_id, 'create:demand', key])));
    const theme = `待审核需求-${randomUUID()}`;
    const body = {
      category_id: category,
      theme,
      service_mode: 'online',
      meeting_time: new Date(Date.now() + 7200000).toISOString(),
      budget: 3850,
      channel: 'balance',
      city_code: '310100',
      is_anonymous: true,
    };
    const send = () =>
      api()
        .post(`${root}/demands`)
        .set('Authorization', signed(user))
        .set('Idempotency-Key', key)
        .send(body);
    const audit = vi.spyOn(app.get(ContentAudit), 'audit').mockResolvedValue('review');
    try {
      const first = await send().expect(422);
      expect(first.body.code).toBe(46002);
      await send().expect(422);
      expect(audit).toHaveBeenCalledTimes(1);
      const moderation = await db
        .selectFrom('content_audits')
        .select(['id', 'biz_id', 'machine_result'])
        .where('biz_type', '=', 'submission')
        .where('content_ref', '=', theme)
        .execute();
      expect(moderation).toEqual([
        { id: expect.any(String), biz_id: '0', machine_result: 'review' },
      ]);
      expect(
        await db.selectFrom('payments').select('id').where('user_id', '=', user.user_id).execute(),
      ).toEqual([]);
      await db
        .updateTable('content_audits')
        .set({ manual_result: 'pass' })
        .where('id', '=', moderation[0]!.id)
        .execute();
      const accepted = await send().expect(201);
      const replay = await send().expect(201);
      expect(replay.body.data.id).toBe(accepted.body.data.id);
      expect(audit).toHaveBeenCalledTimes(1);
      expect(
        await db.selectFrom('payments').select('id').where('user_id', '=', user.user_id).execute(),
      ).toHaveLength(1);
    } finally {
      audit.mockRestore();
      await db
        .deleteFrom('content_audits')
        .where('biz_type', '=', 'submission')
        .where('content_ref', '=', theme)
        .execute();
    }
  });

  async function publish(user: Session, extra: object = {}) {
    const key = randomUUID();
    keys.add(hashField('idempotency-key', JSON.stringify([user.user_id, 'create:demand', key])));
    const body = {
      category_id: category,
      theme: `派单测试${randomUUID()}`,
      service_mode: 'online',
      meeting_time: new Date(Date.now() + 7200000).toISOString(),
      budget: 3850,
      channel: 'balance',
      city_code: '310100',
      lat: 31.23,
      lng: 121.47,
      ...extra,
    };
    const send = () =>
      api()
        .post(`${root}/demands`)
        .set('Authorization', signed(user))
        .set('Idempotency-Key', key)
        .send(body);
    const result = await send().expect(201);
    expect((await send().expect(201)).body.data).toEqual(result.body.data);
    return result.body.data as {
      id: string;
      theme: string;
      status: string;
      payment: { payment_id: string; payment_no: string };
    };
  }

  async function apply(user: Session, id: string) {
    return (
      await api()
        .post(`${root}/demands/${id}/applications`)
        .set('Authorization', signed(user))
        .send({ quote: 5000 })
        .expect(201)
    ).body.data.id as string;
  }
  const choose = (owner: Session, id: string, application_id: string) =>
    api()
      .post(`${root}/demands/${id}/choose`)
      .set('Authorization', signed(owner))
      .send({ application_id });
  const close = (owner: Session, id: string) =>
    api()
      .post(`${root}/demands/${id}/close`)
      .set('Authorization', signed(owner))
      .send({ reason: '测试关闭' });
  const balance = async (owner: Session) =>
    (
      await db
        .selectFrom('wallets')
        .select('balance')
        .where('user_id', '=', owner.user_id)
        .executeTakeFirstOrThrow()
    ).balance;

  it('denies every publisher-only action against another user’s prepayment', async () => {
    const [owner, outsider, expert] = await Promise.all([register(), register(), register(true)]);
    const pending = await publish(owner, { channel: 'wechat' });
    const headers = { Authorization: signed(outsider) };
    await api().get(`${root}/demands/${pending.id}/payment`).set(headers).expect(403);
    await api().get(`${root}/demands/${pending.id}/close-preview`).set(headers).expect(403);
    await close(outsider, pending.id).expect(403);
    await api()
      .get(`${root}/demands/${pending.id}/payment`)
      .set('Authorization', signed(owner))
      .expect(200);
    const paid = await publish(owner);
    const application = await apply(expert, paid.id);
    await choose(outsider, paid.id, application).expect(403);
    await close(outsider, paid.id).expect(403);
    expect(await balance(owner)).toBe('6150');
  });

  it('selects only one expert, transfers the original prepayment and settles from that record', async () => {
    const [owner, a, b] = await Promise.all([register(), register(true), register(true)]);
    const demand = await publish(owner);
    expect(demand.status).toBe('open');
    const [aId, bId] = await Promise.all([apply(a, demand.id), apply(b, demand.id)]);
    const outcomes = await Promise.all([
      choose(owner, demand.id, aId),
      choose(owner, demand.id, bId),
    ]);
    expect(outcomes.map((response) => response.status).sort()).toEqual([200, 409]);
    const success = outcomes.find((response) => response.status === 200)!.body.data;
    const expert = success.application_id === aId ? a : b;
    expect(success).toMatchObject({ order_status: 'accepted', total_amount: 3850 });
    const duplicate = randomUUID();
    keys.add(
      hashField(
        'idempotency-key',
        JSON.stringify([owner.user_id, `pay:order:${success.order_id}`, duplicate]),
      ),
    );
    await api()
      .post(`${root}/orders/${success.order_id}/pay`)
      .set('Authorization', signed(owner))
      .set('Idempotency-Key', duplicate)
      .send({ channel: 'balance' })
      .expect(409);
    expect(await balance(owner)).toBe('6150');
    expect(
      await db
        .selectFrom('payments')
        .select('biz_type')
        .where('user_id', '=', owner.user_id)
        .execute(),
    ).toEqual([{ biz_type: 'demand' }]);
    const awards = await db
      .selectFrom('demand_applications')
      .select('id')
      .where('demand_id', '=', demand.id)
      .where('status', '=', 'chosen')
      .execute();
    expect(awards).toEqual([{ id: success.application_id }]);
    for (const action of ['checkin', 'finish']) {
      await api()
        .post(`${root}/orders/${success.order_id}/${action}`)
        .set('Authorization', signed(expert))
        .send({})
        .expect(200);
    }
    await api()
      .post(`${root}/orders/${success.order_id}/confirm`)
      .set('Authorization', signed(owner))
      .expect(200);
    expect(await balance(expert)).toBe('3080');
    const saved = await db
      .selectFrom('demands')
      .select('status')
      .where('id', '=', demand.id)
      .executeTakeFirstOrThrow();
    expect(saved.status).toBe('completed');
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('serializes closing against choosing, with only one financial outcome', async () => {
    const [owner, expert] = await Promise.all([register(), register(true)]);
    const demand = await publish(owner);
    const application = await apply(expert, demand.id);
    const stale = await db
      .selectFrom('demands')
      .selectAll()
      .where('id', '=', demand.id)
      .executeTakeFirstOrThrow();
    const outcomes = await Promise.all([
      close(owner, demand.id),
      choose(owner, demand.id, application),
    ]);
    expect(outcomes.map((response) => response.status).sort()).toEqual([200, 409]);
    const closed = outcomes[0].status === 200;
    const linked = await db
      .selectFrom('orders')
      .select('id')
      .where('demand_id', '=', demand.id)
      .execute();
    const refunds = await db
      .selectFrom('refunds')
      .select('amount')
      .where('payment_id', '=', demand.payment.payment_id)
      .execute();
    expect(linked).toHaveLength(closed ? 0 : 1);
    expect(refunds).toEqual(closed ? [{ amount: '3850' }] : []);
    expect(await balance(owner)).toBe(closed ? '10000' : '6150');
    await expect(
      db
        .transaction()
        .execute((tx) => app.get(DemandStateMachine).transition(tx, stale, 'expired')),
    ).rejects.toMatchObject({ code: 40901 });
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('refunds an expired prepaid demand once and closes an unpaid demand without a refund', async () => {
    const owner = await register();
    const paid = await publish(owner);
    const unpaid = await publish(owner, { channel: 'wechat', is_anonymous: true });
    expect(unpaid.status).toBe('pending_payment');
    await api().get(`${root}/demands/${unpaid.id}`).expect(400);
    const draftPayment = `${root}/demands/${unpaid.id}/payment`;
    await api().get(draftPayment).expect(401);
    const resumed = await api().get(draftPayment).set('Authorization', signed(owner)).expect(200);
    expect(resumed.body.data).toEqual(unpaid.payment);
    expect(resumed.text).not.toMatch(/"publisher_id"|"buyer_id"|"user_id"/);
    const old = new Date('1999-01-01T00:00:00Z');
    const now = new Date('2000-01-01T00:00:00Z');
    await db.updateTable('demands').set({ expires_at: old }).where('id', '=', paid.id).execute();
    await db.updateTable('demands').set({ created_at: old }).where('id', '=', unpaid.id).execute();
    const jobs = app.get(DemandService);
    const runs = await Promise.all([jobs.sweep(now), jobs.sweep(now)]);
    expect(runs[0] + runs[1]).toBe(2);
    expect(await jobs.sweep(now)).toBe(0);
    await api().get(draftPayment).set('Authorization', signed(owner)).expect(409);
    expect(await balance(owner)).toBe('10000');
    const rows = await db
      .selectFrom('demands')
      .select(['id', 'status'])
      .where('id', 'in', [paid.id, unpaid.id])
      .execute();
    expect(Object.fromEntries(rows.map(({ id, status }) => [id, status]))).toEqual({
      [paid.id]: 'expired',
      [unpaid.id]: 'closed',
    });
    const refs = await db
      .selectFrom('refunds')
      .select(['payment_id', 'amount', 'status'])
      .where('payment_id', 'in', [paid.payment.payment_id, unpaid.payment.payment_id])
      .execute();
    expect(refs).toEqual([
      { payment_id: paid.payment.payment_id, amount: '3850', status: 'succeeded' },
    ]);
    expect(
      (
        await db
          .selectFrom('payments')
          .select('status')
          .where('id', '=', unpaid.payment.payment_id)
          .executeTakeFirstOrThrow()
      ).status,
    ).toBe('closed');
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('opens on a signed callback and closes through the original external channel', async () => {
    const owner = await register();
    const demand = await publish(owner, { channel: 'wechat' });
    const body = JSON.stringify({
      payment_no: demand.payment.payment_no,
      trade_no: `m5-${randomUUID()}`,
    });
    const signature = createHmac('sha256', webhook).update(body).digest('hex');
    const callback = () =>
      api()
        .post(`${root}/payments/notify/wechat`)
        .set('Content-Type', 'application/json')
        .set('X-Payment-Signature', signature)
        .send(body);
    await Promise.all([callback().expect(200), callback().expect(200)]);
    const preview = await api()
      .get(`${root}/demands/${demand.id}/close-preview`)
      .set('Authorization', signed(owner))
      .expect(200);
    expect(preview.body.data).toMatchObject({
      status: 'open',
      refund_amount: 3850,
      refund_channel: 'wechat',
    });
    await close(owner, demand.id).expect(200);
    const refund = await db
      .selectFrom('refunds')
      .select(['amount', 'channel_refund_no'])
      .where('payment_id', '=', demand.payment.payment_id)
      .executeTakeFirstOrThrow();
    expect(refund).toEqual({ amount: '3850', channel_refund_no: `mock-r_demand_${demand.id}` });
    expect(await balance(owner)).toBe('10000');
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('omits the publisher in anonymous responses including linked orders and their timelines', async () => {
    const [owner, expert] = await Promise.all([register(), register(true)]);
    const demand = await publish(owner, { is_anonymous: true, address: '测试私密地址' });
    const id = demand.id;
    const responses = await Promise.all([
      api().get(`${root}/demands/${id}`).expect(200),
      api().get(`${root}/demands/${id}`).set('Authorization', signed(owner)).expect(200),
      api().get(`${root}/demands`).query({ scope: 'city', city_code: '310100' }).expect(200),
      api().get(`${root}/demands`).query({ scope: 'nearby', lat: 31.23, lng: 121.47 }).expect(200),
      api()
        .get(`${root}/demands`)
        .query({ scope: 'mine' })
        .set('Authorization', signed(owner))
        .expect(200),
      api().get(`${root}/search`).query({ q: demand.theme, type: 'demand' }).expect(200),
      api()
        .get(`${root}/demands/${id}/close-preview`)
        .set('Authorization', signed(owner))
        .expect(200),
    ]);
    const noPublisher = (value: unknown) =>
      expect(JSON.stringify(value)).not.toMatch(/"publisher_id"|"buyer_id"/);
    noPublisher(demand);
    for (const response of responses) {
      const one =
        response.body.data.items?.find((item: { id: string }) => item.id === id) ??
        response.body.data;
      expect(one.id).toBe(id);
      noPublisher(one);
    }
    expect(responses[0].body.data.address).toBeUndefined();
    const like = () =>
      api().post(`${root}/demands/${id}/like`).set('Authorization', signed(expert)).expect(200);
    expect((await like()).body.data.like_count).toBe(1);
    expect((await like()).body.data.like_count).toBe(1);
    await api()
      .delete(`${root}/demands/${id}/like`)
      .set('Authorization', signed(expert))
      .expect(200);
    await apply(expert, id);
    await api()
      .delete(`${root}/demands/${id}/applications/me`)
      .set('Authorization', signed(expert))
      .expect(200);
    const selected = await choose(owner, id, await apply(expert, id)).expect(200);
    noPublisher(selected.body.data);
    const order = await api()
      .get(`${root}/orders/${selected.body.data.order_id}`)
      .set('Authorization', signed(expert))
      .expect(200);
    const list = await api()
      .get(`${root}/orders`)
      .query({ role: 'expert' })
      .set('Authorization', signed(expert))
      .expect(200);
    const chosen = await api()
      .get(`${root}/demands/${id}`)
      .set('Authorization', signed(expert))
      .expect(200);
    for (const result of [order, list, chosen]) noPublisher(result.body.data);
    expect(
      order.body.data.events.every(
        (event: { actor_id?: string }) => event.actor_id !== owner.user_id,
      ),
    ).toBe(true);
    expect(await ledger.reconcile()).toEqual([]);
  });
});
