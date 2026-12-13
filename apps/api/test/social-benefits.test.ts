import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const load = createRequire(import.meta.url);
const { createApp } = load('../dist/app.js') as typeof import('../src/app');
const { Database } = load('../dist/common/database.js') as typeof import('../src/common/database');
const { RedisConnection } = load('../dist/common/redis.js') as typeof import('../src/common/redis');
const { hashField, encryptField } = load(
  '../dist/common/field-crypto.js',
) as typeof import('../src/common/field-crypto');
const { LedgerService } = load('../dist/common/ledger.js') as typeof import('../src/common/ledger');
const { awardGradeTask } = load(
  '../dist/common/grade-tasks.js',
) as typeof import('../src/common/grade-tasks');
type Session = { user_id: string; access_token: string };
const root = '/api/v1';
const bearer = (session: Session) => `Bearer ${session.access_token}`;

describe('M6 social, coins and benefits', () => {
  let app: INestApplication;
  let db: InstanceType<typeof Database>;
  const previous = {
    REDIS_URL: process.env.REDIS_URL,
    MOCK_APPLE_WEBHOOK_SECRET: process.env.MOCK_APPLE_WEBHOOK_SECRET,
    MOCK_IM_WEBHOOK_SECRET: process.env.MOCK_IM_WEBHOOK_SECRET,
  };
  const appleKey = randomBytes(32);
  const imKey = randomBytes(32);
  const users: string[] = [];
  const appleIds = new Set<string>();
  const idem = new Set<string>();
  const templates: number[] = [];

  beforeAll(async () => {
    const redis = new URL(previous.REDIS_URL!);
    redis.pathname = '/10';
    process.env.REDIS_URL = redis.toString();
    process.env.MOCK_APPLE_WEBHOOK_SECRET = appleKey.toString('hex');
    process.env.MOCK_IM_WEBHOOK_SECRET = imKey.toString('hex');
    app = await createApp();
    await app.init();
    db = app.get(Database);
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
      if (!db || !users.length) return;
      await db.transaction().execute(async (tx) => {
        const videos = tx.selectFrom('videos').select('id').where('user_id', 'in', users);
        await tx.deleteFrom('video_likes').where('video_id', 'in', videos).execute();
        await tx.deleteFrom('videos').where('user_id', 'in', users).execute();
        await tx.deleteFrom('reports').where('reporter_id', 'in', users).execute();
        await tx
          .deleteFrom('content_audits')
          .where('biz_id', 'in', users)
          .where('biz_type', 'in', ['nickname', 'avatar', 'bio'])
          .execute();
        await tx.deleteFrom('user_coupons').where('user_id', 'in', users).execute();
        if (templates.length)
          await tx.deleteFrom('coupon_templates').where('id', 'in', templates).execute();
        await tx.deleteFrom('skills').where('user_id', 'in', users).execute();
        await tx.deleteFrom('payments').where('user_id', 'in', users).execute();
        await tx.deleteFrom('iap_transactions').where('user_id', 'in', users).execute();
        if (appleIds.size)
          await tx
            .deleteFrom('iap_refund_notices')
            .where('transaction_id', 'in', [...appleIds])
            .execute();
        await tx.deleteFrom('contact_unlocks').where('viewer_id', 'in', users).execute();
        await tx.deleteFrom('user_contacts').where('user_id', 'in', users).execute();
        await tx.deleteFrom('profile_visits').where('visitor_id', 'in', users).execute();
        await tx.deleteFrom('follows').where('follower_id', 'in', users).execute();
        await tx.deleteFrom('blocks').where('blocker_id', 'in', users).execute();
        await tx.deleteFrom('wallet_ledger').where('user_id', 'in', users).execute();
        await tx.deleteFrom('identity_verifications').where('user_id', 'in', users).execute();
        await tx.deleteFrom('refresh_tokens').where('user_id', 'in', users).execute();
        await tx.deleteFrom('user_task_records').where('user_id', 'in', users).execute();
        await tx.deleteFrom('user_grades').where('user_id', 'in', users).execute();
        await tx.deleteFrom('user_settings').where('user_id', 'in', users).execute();
        await tx.deleteFrom('wallets').where('user_id', 'in', users).execute();
        await tx.deleteFrom('users').where('id', 'in', users).execute();
        if (idem.size)
          await tx
            .deleteFrom('request_idempotency')
            .where('key_hash', 'in', [...idem])
            .execute();
      });
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await app?.close();
    }
  });

  const api = () => request(app.getHttpServer());
  async function register(options: { verified?: boolean; expert?: boolean } = {}) {
    const phone = `199${randomInt(10000000, 100000000)}`;
    await api().post(`${root}/auth/sms-code`).send({ phone, scene: 'login' }).expect(200);
    const response = await api()
      .post(`${root}/auth/login/sms`)
      .send({ phone, code: '123456' })
      .expect(200);
    const user = response.body.data as Session;
    users.push(user.user_id);
    if (options.verified || options.expert) {
      const tag = `m6-test-${randomUUID()}`;
      await db
        .insertInto('identity_verifications')
        .values({
          user_id: user.user_id,
          provider: 'tencent_faceid',
          biz_token: tag,
          status: 'passed',
          id_card_enc: encryptField(tag),
          id_card_hash: hashField('id-card', tag),
          real_name_enc: encryptField('社交测试'),
          verified_at: new Date(),
        })
        .execute();
    }
    if (options.expert)
      await db
        .updateTable('users')
        .set({ is_expert: true })
        .where('id', '=', user.user_id)
        .execute();
    return user;
  }

  async function configure(expert: Session, unlock_price: number, wechat: string) {
    const outcome = await api()
      .put(`${root}/me/contact`)
      .set('Authorization', bearer(expert))
      .send({ is_open: true, unlock_price, wechat })
      .expect(200);
    expect(outcome.body.data).toEqual({ is_open: true, unlock_price });
    const stored = await db
      .selectFrom('user_contacts')
      .select('wechat_enc')
      .where('user_id', '=', expert.user_id)
      .executeTakeFirstOrThrow();
    expect(stored.wechat_enc).toMatch(/^v1\./);
  }

  function unlock(viewer: Session, expert: Session, key = randomUUID()) {
    idem.add(
      hashField(
        'idempotency-key',
        JSON.stringify([viewer.user_id, `contact:unlock:${expert.user_id}`, key]),
      ),
    );
    return api()
      .post(`${root}/users/${expert.user_id}/contact/unlock`)
      .set('Authorization', bearer(viewer))
      .set('Idempotency-Key', key);
  }

  function purchase(
    viewer: Session,
    transactionId: string,
    productId = 'com.skillplatform.coin.60',
  ) {
    appleIds.add(transactionId);
    return api()
      .post(`${root}/iap/apple/verify`)
      .set('Authorization', bearer(viewer))
      .send({
        signed_transaction: JSON.stringify({
          transaction_id: transactionId,
          product_id: productId,
        }),
      });
  }

  function refund(transactionId: string, signed = true) {
    appleIds.add(transactionId);
    const body = JSON.stringify({
      signedPayload: JSON.stringify({ notification_type: 'REFUND', transaction_id: transactionId }),
    });
    const signature = signed
      ? createHmac('sha256', appleKey).update(body).digest('hex')
      : '0'.repeat(64);
    return api()
      .post(`${root}/iap/apple/notify`)
      .set('Content-Type', 'application/json')
      .set('X-Apple-Signature', signature)
      .send(body);
  }

  async function funds(viewer: Session) {
    return (await api().get(`${root}/me/wallet`).set('Authorization', bearer(viewer)).expect(200))
      .body.data.coin_balance;
  }

  it('issues Android coin and VIP entitlements only once after payment', async () => {
    const viewer = await register();
    const other = await register();
    const { OrderPayments } = load(
      '../dist/modules/home/orders/order-payments.service.js',
    ) as typeof import('../src/modules/home/orders/order-payments.service');
    const payments = app.get(OrderPayments);
    for (const kind of ['coin', 'vip']) {
      const products = await api()
        .get(root + (kind === 'coin' ? '/coins/products?platform=android' : '/vip/plans'))
        .expect(200);
      const key = randomUUID();
      idem.add(hashField('idempotency-key', JSON.stringify([viewer.user_id, 'pay:digital', key])));
      const pay = () =>
        api()
          .post(root + '/digital/pay')
          .set('Authorization', bearer(viewer))
          .set('Idempotency-Key', key)
          .send({
            kind,
            product_id: products.body.data[0].id,
            channel: kind === 'coin' ? 'wechat' : 'alipay',
          })
          .expect(200);
      const id = (await pay()).body.data.payment_id;
      expect((await pay()).body.data.payment_id).toBe(id);
      const check = (s: Session) =>
        api()
          .get(root + '/payments/' + id + '/status')
          .set('Authorization', bearer(s));
      await check(other).expect(403);
      expect((await check(viewer)).body.data.status).toBe('created');
      await Promise.all([
        payments.devSucceed(viewer.user_id, id),
        payments.devSucceed(viewer.user_id, id),
      ]);
      expect((await check(viewer)).body.data.status).toBe('succeeded');
    }
    expect(await funds(viewer)).toBe(60);
    const user = await db
      .selectFrom('users')
      .select('vip_level')
      .where('id', '=', viewer.user_id)
      .executeTakeFirstOrThrow();
    expect(user.vip_level).toBe(1);
    expect(await app.get(LedgerService).reconcile()).toEqual([]);
  });

  it('charges once across simultaneous keys and rechecks blocks even on idempotent replay', async () => {
    const [viewer, expert, other, unverified] = await Promise.all([
      register({ verified: true }),
      register({ expert: true }),
      register({ expert: true }),
      register(),
    ]);
    await configure(expert, 40, 'test_wechat_1');
    await configure(other, 30, 'test_wechat_2');
    const denied = await unlock(viewer, expert).expect(422);
    expect(denied.body.code).toBe(46001);
    const identity = await unlock(unverified, expert).expect(403);
    expect(identity.body.code).toBe(40301);
    const tx = randomUUID();
    await Promise.all([purchase(viewer, tx).expect(200), purchase(viewer, tx).expect(200)]);
    const key = randomUUID();
    const results = await Promise.all([
      unlock(viewer, expert, key).expect(200),
      unlock(viewer, expert).expect(200),
    ]);
    expect(results.every((response) => response.body.data.wechat === 'test_wechat_1')).toBe(true);
    expect(await funds(viewer)).toBe(20);
    const debits = await db
      .selectFrom('wallet_ledger')
      .select('change')
      .where('user_id', '=', viewer.user_id)
      .where('purpose', '=', 'coin_spend_contact')
      .execute();
    expect(debits).toEqual([{ change: '-40' }]);
    const low = await unlock(viewer, other).expect(422);
    expect(low.body.code).toBe(46001);
    const persisted = await db
      .selectFrom('request_idempotency')
      .select('response')
      .where('key_hash', 'in', [...idem])
      .execute();
    expect(JSON.stringify(persisted)).not.toContain('test_wechat_1');
    await api()
      .post(`${root}/users/${viewer.user_id}/block`)
      .set('Authorization', bearer(expert))
      .expect(200);
    const blocked = await unlock(viewer, expert, key).expect(403);
    expect(blocked.body.code).toBe(40302);
    await api()
      .get(`${root}/users/${expert.user_id}`)
      .set('Authorization', bearer(viewer))
      .expect(403);
    expect(await app.get(LedgerService).reconcile()).toEqual([]);
  });

  it('credits concurrent StoreKit replay once and reconciles', async () => {
    const viewer = await register();
    const tx = randomUUID();
    await Promise.all([purchase(viewer, tx).expect(200), purchase(viewer, tx).expect(200)]);
    expect(await funds(viewer)).toBe(60);
    expect(await app.get(LedgerService).reconcile()).toEqual([]);
  });

  it('claws coins back once, permits a negative balance and ignores purchases refunded beforehand', async () => {
    const [viewer, expert, second] = await Promise.all([
      register({ verified: true }),
      register({ expert: true }),
      register({ expert: true }),
    ]);
    await configure(expert, 50, 'refund_test_1');
    await configure(second, 0, 'refund_test_2');
    const tx = randomUUID();
    await purchase(viewer, tx).expect(200);
    await unlock(viewer, expert).expect(200);
    await refund(tx, false).expect(401);
    await Promise.all([refund(tx).expect(200), refund(tx).expect(200)]);
    expect(await funds(viewer)).toBe(-50);
    const denied = await unlock(viewer, second).expect(422);
    expect(denied.body.code).toBe(46001);
    const before = randomUUID();
    await refund(before).expect(200);
    const refunded = await purchase(viewer, before).expect(200);
    expect(refunded.body.data).toMatchObject({ status: 'refunded', coins: 0 });
    expect(await funds(viewer)).toBe(-50);
    await purchase(viewer, randomUUID()).expect(200);
    expect(await funds(viewer)).toBe(10);
    const records = await api()
      .get(`${root}/me/coins/records`)
      .set('Authorization', bearer(viewer))
      .expect(200);
    expect(
      records.body.data.items.filter((row: { purpose: string }) => row.purpose === 'coin_refund'),
    ).toMatchObject([{ change: -60, balance_after: -50 }]);
    expect(await app.get(LedgerService).reconcile()).toEqual([]);
  });

  it('tracks a single daily VIP free unlock and honors closure', async () => {
    const [viewer, a, b] = await Promise.all([
      register({ verified: true }),
      register({ expert: true }),
      register({ expert: true }),
    ]);
    await configure(a, 20, 'vip_test_1');
    await configure(b, 20, 'vip_test_2');
    const reference = randomUUID();
    await purchase(viewer, reference, 'com.skillplatform.vip.month').expect(200);
    await unlock(viewer, a).expect(200);
    await unlock(viewer, a).expect(200);
    await unlock(viewer, b).expect(422);
    const result = await db
      .selectFrom('contact_unlocks')
      .select(['used_vip', 'coin_cost'])
      .where('viewer_id', '=', viewer.user_id)
      .execute();
    expect(result).toEqual([{ used_vip: true, coin_cost: '0' }]);
    await api()
      .put(`${root}/me/contact`)
      .set('Authorization', bearer(a))
      .send({ is_open: false })
      .expect(200);
    const status = await api()
      .get(`${root}/users/${a.user_id}/contact`)
      .set('Authorization', bearer(viewer))
      .expect(200);
    expect(status.body.data).toMatchObject({ is_open: false, unlocked: false });
    expect(status.body.data.wechat).toBeUndefined();
    await refund(reference).expect(200);
    expect(
      (
        await db
          .selectFrom('users')
          .select('vip_level')
          .where('id', '=', viewer.user_id)
          .executeTakeFirstOrThrow()
      ).vip_level,
    ).toBe(0);
    const config = await api().get(`${root}/config`).expect(200);
    expect(config.body.data.contact_unlock_notice).toEqual(expect.any(String));
  });

  it('applies profile moderation, social filters, visit privacy and signed IM policy', async () => {
    const [a, b] = await Promise.all([register(), register({ expert: true })]);
    await api()
      .put(`${root}/me/profile`)
      .set('Authorization', bearer(b))
      .send({ nickname: '测试达人B', bio: '简介' })
      .expect(200);
    await api()
      .put(`${root}/me/profile`)
      .set('Authorization', bearer(b))
      .send({ nickname: '违规内容' })
      .expect(422);
    const info = await api()
      .get(`${root}/users/${b.user_id}`)
      .set('Authorization', bearer(a))
      .expect(200);
    expect(info.body.data).toMatchObject({ nickname: '测试达人B', is_verified: true });
    await api()
      .post(`${root}/users/${b.user_id}/follow`)
      .set('Authorization', bearer(a))
      .expect(200);
    const following = await api()
      .get(`${root}/me/following`)
      .set('Authorization', bearer(a))
      .expect(200);
    expect(following.body.data.items.map((item: { id: string }) => item.id)).toEqual([b.user_id]);
    await api()
      .put(`${root}/me/settings`)
      .set('Authorization', bearer(b))
      .send({ record_profile_visits: false, allow_stranger_msg: false })
      .expect(200);
    const visit = () =>
      api().post(`${root}/users/${b.user_id}/visit`).set('Authorization', bearer(a)).expect(200);
    expect((await visit()).body.data.recorded).toBe(false);
    await api()
      .put(`${root}/me/settings`)
      .set('Authorization', bearer(b))
      .send({ record_profile_visits: true })
      .expect(200);
    expect((await visit()).body.data.recorded).toBe(true);
    const visitors = await api()
      .get(`${root}/me/visitors`)
      .set('Authorization', bearer(b))
      .expect(200);
    expect(visitors.body.data.items.map((item: { id: string }) => item.id)).toEqual([a.user_id]);

    const mockMessage = (text: string, valid = true) => {
      const body = JSON.stringify({ from_id: a.user_id, to_id: b.user_id, text });
      const signature = valid
        ? createHmac('sha256', imKey).update(body).digest('hex')
        : '0'.repeat(64);
      return api()
        .post(`${root}/im/callback`)
        .set('Content-Type', 'application/json')
        .set('X-IM-Signature', signature)
        .send(body);
    };
    await mockMessage('你好', false).expect(401);
    await mockMessage('你好').expect(403);
    await api()
      .post(`${root}/users/${a.user_id}/follow`)
      .set('Authorization', bearer(b))
      .expect(200);
    await mockMessage('你好').expect(200);
    await mockMessage('违规消息').expect(422);
    await api().get(`${root}/im/usersig`).set('Authorization', bearer(a)).expect(200);

    const reasons = await api().get(`${root}/report-reasons`).expect(200);
    await api()
      .post(`${root}/reports`)
      .set('Authorization', bearer(a))
      .send({
        target_type: 'user',
        target_id: b.user_id,
        reason_id: reasons.body.data[0].id,
      })
      .expect(201);
    const video = await db
      .insertInto('videos')
      .values({
        user_id: b.user_id,
        vod_file_id: randomUUID(),
        cover_url: 'https://example.test/cover.png',
        audit_status: 'approved',
        visibility: 'public',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.insertInto('video_likes').values({ user_id: a.user_id, video_id: video.id }).execute();
    const likes = await api().get(`${root}/me/likes`).set('Authorization', bearer(a)).expect(200);
    const likedBy = await api()
      .get(`${root}/me/liked-by`)
      .set('Authorization', bearer(b))
      .expect(200);
    expect(likes.body.data.items[0].id).toBe(video.id);
    expect(likedBy.body.data.items[0].id).toBe(a.user_id);
    await api()
      .post(`${root}/users/${a.user_id}/block`)
      .set('Authorization', bearer(b))
      .expect(200);
    await mockMessage('你好').expect(403);
    const followers = await api()
      .get(`${root}/me/followers`)
      .set('Authorization', bearer(b))
      .expect(200);
    expect(followers.body.data.items).toEqual([]);
    const blocks = await api().get(`${root}/me/blocks`).set('Authorization', bearer(b)).expect(200);
    expect(blocks.body.data.items[0].id).toBe(a.user_id);
    await api()
      .delete(`${root}/users/${a.user_id}/block`)
      .set('Authorization', bearer(b))
      .expect(200);
  });

  it('serves the catalog, eligible coupons and one-time grade task awards', async () => {
    const [a, holder] = await Promise.all([register(), register({ expert: true })]);
    await api().get(`${root}/coins/products?platform=ios`).expect(200);
    await api().get(`${root}/vip/plans`).expect(200);
    const category = (
      await db
        .selectFrom('skill_categories')
        .select('id')
        .where('name', '=', '摄影服务')
        .executeTakeFirstOrThrow()
    ).id;
    const skill = await db
      .insertInto('skills')
      .values({
        user_id: holder.user_id,
        category_id: category,
        status: 'online',
        title: '优惠券测试',
        description: '集成测试',
        price: '3600',
        price_unit: 'hour',
        service_modes: ['online'],
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const template = await db
      .insertInto('coupon_templates')
      .values({
        name: '五折测试',
        coupon_type: 'percent',
        value: '5000',
        min_amount: '1000',
        valid_days: 7,
        category_id: category,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    templates.push(template.id);
    const [eligible, expired] = await db
      .insertInto('user_coupons')
      .values([
        {
          user_id: a.user_id,
          template_id: template.id,
          expires_at: new Date(Date.now() + 3600000),
        },
        {
          user_id: a.user_id,
          template_id: template.id,
          expires_at: new Date(Date.now() - 3600000),
        },
      ])
      .returning('id')
      .execute();
    const available = await api()
      .get(`${root}/me/coupons/available`)
      .query({ skill_id: skill.id, amount: 3600 })
      .set('Authorization', bearer(a))
      .expect(200);
    expect(available.body.data.items).toMatchObject([{ id: eligible.id, discount: 1800 }]);
    const history = await api()
      .get(`${root}/me/coupons`)
      .query({ status: 'expired' })
      .set('Authorization', bearer(a))
      .expect(200);
    expect(history.body.data.items).toMatchObject([{ id: expired.id, status: 'expired' }]);
    await api()
      .post(`${root}/account/profile/init`)
      .set('Authorization', bearer(a))
      .send({ nickname: '积分测试', gender: 0 })
      .expect(200);
    await db.transaction().execute(async (tx) => {
      await awardGradeTask(tx, a.user_id, 'first_order', 'test-one');
      await awardGradeTask(tx, a.user_id, 'first_order', 'test-two');
    });
    const grade = await api().get(`${root}/me/grade`).set('Authorization', bearer(a)).expect(200);
    expect(grade.body.data).toMatchObject({ level: 1, score: 50 });
    const tasks = await api()
      .get(`${root}/me/grade/tasks`)
      .set('Authorization', bearer(a))
      .expect(200);
    expect(tasks.body.data.filter((task: { completed: boolean }) => task.completed)).toHaveLength(
      2,
    );
    await api().get(`${root}/grade/privileges`).expect(200);
  });
  it('publishes the social, benefits and IM operations in Swagger', async () => {
    const swagger = await api().get('/api/docs-json').expect(200);
    const operations = Object.values(swagger.body.paths)
      .flatMap((path) => Object.values(path as Record<string, { tags?: string[] }>))
      .filter((operation) =>
        operation.tags?.some((name) => ['Benefits', 'Social', 'IM'].includes(name)),
      );
    expect(operations).toHaveLength(35);
    expect(swagger.body.paths[`${root}/im/tencent/callback`]).toHaveProperty('post');
  });
});
