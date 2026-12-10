import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const load = createRequire(import.meta.url);
const { createApp } = load('../dist/app.js') as typeof import('../src/app');
const { Database } = load('../dist/common/database.js') as typeof import('../src/common/database');
const { LedgerService } = load('../dist/common/ledger.js') as typeof import('../src/common/ledger');
const { RedisConnection } = load('../dist/common/redis.js') as typeof import('../src/common/redis');
const { encryptField, hashField, hashPassword } = load(
  '../dist/common/field-crypto.js',
) as typeof import('../src/common/field-crypto');

const { decodeTotpSecret, totpCode } = load(
  '../dist/modules/admin/totp.js',
) as typeof import('../src/modules/admin/totp');
const root = '/api/v1';
type Session = { user_id: string; access_token: string };
type AdminName = 'admin' | 'reviewer' | 'finance' | 'support';

describe('M7 Admin', () => {
  const oldRedis = process.env.REDIS_URL;
  const requestIds: string[] = [];
  const events: Record<string, string> = {};
  const userIds: string[] = [];
  const configKeys: string[] = [];
  const idempotencyKeys: string[] = [];
  const roleTokens = new Map<AdminName, string>();
  const sessionHashes: string[] = [];
  const fakeId = '11000020000101123X';
  let app: INestApplication;
  let db: InstanceType<typeof Database>;
  let ledger: InstanceType<typeof LedgerService>;

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const admin = (name: AdminName) => bearer(roleTokens.get(name)!);

  function observed(response: Response, action?: string) {
    const id = response.header['x-request-id'] as string;
    requestIds.push(id);
    if (action) events[id] = action;
    return response.body.data;
  }

  beforeAll(async () => {
    const redisUrl = new URL(oldRedis!);
    redisUrl.pathname = '/9';
    process.env.REDIS_URL = redisUrl.toString();
    app = await createApp();
    await app.init();
    db = app.get(Database);
    ledger = app.get(LedgerService);
    await resetLoginLimits();
    for (const username of ['admin', 'reviewer', 'finance', 'support'] as const) {
      const response = await api()
        .post(`${root}/admin/auth/login`)
        .send({ username, password: 'LocalDemoOnly123!' })
        .expect(200);
      const session = observed(response, 'login');
      roleTokens.set(username, session.access_token);
      sessionHashes.push(hashField('admin-session', session.access_token));
    }
  });

  afterAll(async () => {
    try {
      if (!db) return;
      await db.transaction().execute(async (tx) => {
        if (requestIds.length)
          await tx.deleteFrom('admin_audit_logs').where('request_id', 'in', requestIds).execute();
        if (sessionHashes.length)
          await tx.deleteFrom('admin_sessions').where('token_hash', 'in', sessionHashes).execute();
        if (idempotencyKeys.length)
          await tx
            .deleteFrom('request_idempotency')
            .where('key_hash', 'in', idempotencyKeys)
            .execute();
        if (configKeys.length)
          await tx.deleteFrom('app_configs').where('key', 'in', configKeys).execute();
        if (!userIds.length) return;
        const orders = tx.selectFrom('orders').select('id').where('buyer_id', 'in', userIds);
        const payments = tx.selectFrom('payments').select('id').where('user_id', 'in', userIds);
        await tx.deleteFrom('refunds').where('payment_id', 'in', payments).execute();
        await tx.deleteFrom('payments').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('platform_income_ledger').where('order_id', 'in', orders).execute();
        await tx.deleteFrom('disputes').where('order_id', 'in', orders).execute();
        await tx.deleteFrom('order_events').where('order_id', 'in', orders).execute();
        await tx.deleteFrom('orders').where('id', 'in', orders).execute();
        await tx.deleteFrom('demands').where('publisher_id', 'in', userIds).execute();
        await tx.deleteFrom('skills').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('reports').where('reporter_id', 'in', userIds).execute();
        await tx
          .deleteFrom('content_audits')
          .where('biz_type', '=', 'nickname')
          .where('biz_id', 'in', userIds)
          .execute();
        await tx.deleteFrom('withdrawals').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('wallet_ledger').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('wallets').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('user_task_records').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('user_grades').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('user_settings').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('identity_verifications').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('refresh_tokens').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('admin_accounts').where('user_id', 'in', userIds).execute();
        await tx.deleteFrom('users').where('id', 'in', userIds).execute();
      });
    } finally {
      await app?.close();
      process.env.REDIS_URL = oldRedis;
    }
  });

  async function resetLoginLimits() {
    await app
      .get(RedisConnection)
      .del(
        ...['::1', '127.0.0.1', '::ffff:127.0.0.1'].flatMap((ip) => [
          `admin:login:${hashField('admin-login', ip)}`,
          `traffic:ip:admin-login:${hashField('rate-limit', ip)}`,
        ]),
      );
  }

  async function register(card?: string) {
    const phone = `199${randomInt(10000000, 100000000)}`;
    await api().post(`${root}/auth/sms-code`).send({ phone, scene: 'login' }).expect(200);
    const response = await api()
      .post(`${root}/auth/login/sms`)
      .send({ phone, code: '123456' })
      .expect(200);
    const user = response.body.data as Session;
    userIds.push(user.user_id);
    if (card) {
      await db
        .insertInto('identity_verifications')
        .values({
          user_id: user.user_id,
          provider: 'tencent_faceid',
          biz_token: randomUUID(),
          real_name_enc: encryptField('测试姓名'),
          id_card_enc: encryptField(card),
          id_card_hash: hashField('id-card', card),
          status: 'passed',
          verified_at: new Date(),
        })
        .execute();
    }
    return user;
  }

  function idempotent(user: Session, path: string, scope: string, payload: object) {
    const key = randomUUID();
    idempotencyKeys.push(hashField('idempotency-key', JSON.stringify([user.user_id, scope, key])));
    return api()
      .post(`${root}/${path}`)
      .set(bearer(user.access_token))
      .set('Idempotency-Key', key)
      .send(payload);
  }

  function fund(user: Session, amount: bigint) {
    return db.transaction().execute((tx) =>
      ledger.post(tx, {
        userId: user.user_id,
        account: 'balance',
        change: amount,
        purpose: 'admin_adjust',
        bizType: 'm7_test',
        bizId: user.user_id,
      }),
    );
  }

  async function wallet(user: Session) {
    return (await api().get(`${root}/me/wallet`).set(bearer(user.access_token)).expect(200)).body
      .data;
  }

  it('enforces the role policy on every admin endpoint', async () => {
    const endpoints: [method: 'get' | 'post' | 'put', path: string, ...roles: AdminName[]][] = [
      ['get', 'auth/me', 'reviewer', 'finance', 'support'],
      ['post', 'auth/logout', 'reviewer', 'finance', 'support'],
      ['get', 'moderation', 'reviewer'],
      ['post', 'moderation/1/resolve', 'reviewer'],
      ['get', 'users', 'support'],
      ['post', 'users/1/ban', 'support'],
      ['get', 'users/1/identity', 'support'],
      ['get', 'orders', 'support', 'finance'],
      ['get', 'disputes', 'support', 'finance'],
      ['post', 'disputes/1/arbitrate', 'finance'],
      ['get', 'finance/withdrawals', 'finance'],
      ['post', 'finance/withdrawals/1/review', 'finance'],
      ['get', 'finance/reconciliation', 'finance'],
      ['get', 'finance/reconciliation/1', 'finance'],
      ['post', 'finance/operations/operation-1/retry', 'finance'],
      ['get', 'finance/iap', 'finance'],
      ['post', 'finance/ledger/platform/export', 'finance'],
      ['get', 'reports', 'support'],
      ['post', 'reports/1/resolve', 'support'],
      ['get', 'risk/accounts', 'support'],
      ['get', 'audit-logs'],
      ['get', 'catalog/configs'],
      ['post', 'catalog/configs'],
      ['put', 'catalog/configs/test'],
    ];
    const user = await register();
    for (const [method, path, ...allowed] of endpoints) {
      await api()[method](`${root}/admin/${path}`).set(bearer(user.access_token)).expect(401);
      for (const role of ['finance', 'reviewer', 'support'] as const) {
        if (allowed.includes(role)) continue;
        const response = await api()[method](`${root}/admin/${path}`).set(admin(role)).expect(403);
        expect(response.body.code).toBe(40302);
      }
    }
    await api().get(`${root}/me/wallet`).set(admin('finance')).expect(401);
    await api().get(`${root}/admin/finance/iap`).set(admin('finance')).expect(200);
    await api().get(`${root}/admin/moderation`).set(admin('reviewer')).expect(200);
    await api().get(`${root}/admin/users`).set(admin('support')).expect(200);
  });

  it('requires TOTP, consumes each step atomically and locks the account after failures', async () => {
    await resetLoginLimits();
    const username = `mfa-${randomUUID()}`;
    const password = randomBytes(18).toString('base64url');
    const vector = Buffer.from('12345678901234567890');
    // The published RFC 6238 reference key and its 59-second test vector.
    const base32 = 'GEZDGNBVGY3TQOJQ' + 'GEZDGNBVGY3TQOJQ';
    expect(decodeTotpSecret(base32)).toEqual(vector);
    expect(totpCode(vector, 1n)).toBe('287082');
    const account = await db
      .insertInto('users')
      .values({
        phone_enc: encryptField(username),
        phone_hash: hashField('admin-test', username),
        nickname: username,
        role: 'admin',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    userIds.push(account.id);
    await db
      .insertInto('admin_accounts')
      .values({
        user_id: account.id,
        username,
        role: 'reviewer',
        password_hash: hashPassword(password),
        totp_secret_enc: encryptField(base32),
      })
      .execute();
    const login = (totp_code?: string, attemptPassword = password) =>
      api()
        .post(`${root}/admin/auth/login`)
        .send({ username, password: attemptPassword, totp_code });
    await login().expect(401);
    const step = BigInt(Math.floor(Date.now() / 30_000));
    const code = totpCode(vector, step);
    await login(totpCode(vector, step - 10n)).expect(401);
    const responses = await Promise.all([login(code), login(code)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 401]);
    const accepted = observed(
      responses.find((response) => response.status === 200)!,
      'login',
    );
    sessionHashes.push(hashField('admin-session', accepted.access_token));
    await api().get(`${root}/admin/auth/me`).set(bearer(accepted.access_token)).expect(200);
    const session = await db
      .selectFrom('admin_sessions')
      .select('mfa_verified_at')
      .where('token_hash', '=', sessionHashes.at(-1)!)
      .executeTakeFirstOrThrow();
    expect(session.mfa_verified_at).toBeInstanceOf(Date);
    await login(code, 'bad-password').expect(401);
    await login(code, 'bad-password').expect(401);
    await login(totpCode(vector, step + 1n)).expect(429);
    const redis = app.get(RedisConnection);
    const accountKey = `admin:login:account:${hashField('admin-login-account', username)}`;
    expect(await redis.ttl(accountKey)).toBeGreaterThan(0);
    await redis.del(accountKey);
  });

  it('settles all three dispute outcomes, records refunds and events, and detects damaged platform income', async () => {
    const buyer = await register();
    const expert = await register(randomUUID());
    const category = await db
      .selectFrom('skill_categories')
      .select('id')
      .where('name', '=', '摄影服务')
      .executeTakeFirstOrThrow();
    const skill = await db
      .insertInto('skills')
      .values({
        user_id: expert.user_id,
        category_id: category.id,
        title: 'M7 交易技能',
        description: '集成测试技能',
        price: 1999,
        price_unit: 'hour',
        service_modes: ['online'],
        status: 'online',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await fund(buyer, 10000n);

    const outcomes = [
      { kind: 'refund', status: 'refunded', refund: 1999, income: 0, fee: 0 },
      { kind: 'release', status: 'completed', refund: 0, income: 1600, fee: 399 },
      { kind: 'partial', status: 'completed', refund: 551, income: 1159, fee: 289 },
    ];
    for (const outcome of outcomes) {
      const orderResponse = await idempotent(buyer, 'orders', 'create:order', {
        skill_id: skill.id,
        quantity: 1,
        service_mode: 'online',
        service_start_at: new Date(Date.now() + 7200000).toISOString(),
      }).expect(201);
      const orderId = orderResponse.body.data.id as string;
      const paid = await idempotent(buyer, `orders/${orderId}/pay`, `pay:order:${orderId}`, {
        channel: 'balance',
      }).expect(200);
      const disputed = await api()
        .post(`${root}/orders/${orderId}/dispute`)
        .set(bearer(buyer.access_token))
        .send({ reason: '服务与约定不符' })
        .expect(200);
      const disputeId = disputed.body.data.dispute.id as string;
      const path = `${root}/admin/disputes/${disputeId}/arbitrate`;
      if (outcome.kind === 'partial') {
        observed(
          await api()
            .post(path)
            .set(admin('finance'))
            .send({ outcome: 'partial', refund_amount: 1999, reason: '边界测试' })
            .expect(400),
        );
      }
      const payload = {
        outcome: outcome.kind,
        reason: `测试说明 ${fakeId}`,
        ...(outcome.kind === 'partial' ? { refund_amount: outcome.refund } : {}),
      };
      const decisions = await Promise.all([
        api().post(path).set(admin('finance')).send(payload),
        api().post(path).set(admin('finance')).send(payload),
      ]);
      expect(decisions.map((decision) => decision.status).sort()).toEqual([200, 409]);
      for (const response of decisions) {
        if (response.status !== 200) {
          observed(response);
          continue;
        }
        const result = observed(response, `arbitrate_${outcome.kind}`);
        expect(result).toMatchObject({
          status: `resolved_${outcome.kind}`,
          refund_amount: outcome.refund,
          order: {
            status: outcome.status,
            expert_income: outcome.income,
            platform_fee: outcome.fee,
          },
        });
      }
      const refunds = await db
        .selectFrom('refunds')
        .select(['amount', 'status'])
        .where('payment_id', '=', paid.body.data.payment_id)
        .execute();
      expect(refunds).toEqual(
        outcome.refund ? [{ amount: String(outcome.refund), status: 'succeeded' }] : [],
      );
      const entries = await db
        .selectFrom('order_events')
        .select(['event_kind', 'refund_amount'])
        .where('order_id', '=', orderId)
        .where('event_kind', 'is not', null)
        .execute();
      expect(entries).toEqual([
        { event_kind: `arbitration_${outcome.kind}`, refund_amount: String(outcome.refund) },
      ]);
      const income = await db
        .selectFrom('platform_income_ledger')
        .select('amount')
        .where('order_id', '=', orderId)
        .execute();
      expect(income).toEqual(outcome.fee ? [{ amount: String(outcome.fee) }] : []);
      const report = await api()
        .get(`${root}/admin/finance/reconciliation/${orderId}`)
        .set(admin('finance'))
        .expect(200);
      expect(report.body.data.orders).toEqual([
        expect.objectContaining({
          paid: '1999',
          expert: String(outcome.income),
          platform: String(outcome.fee),
          refunded: String(outcome.refund),
          held: '0',
          consistent: true,
        }),
      ]);
      expect(report.body.data.discrepancies).toEqual([]);

      if (outcome.fee) {
        try {
          await db
            .updateTable('platform_income_ledger')
            .set({ amount: outcome.fee + 1 })
            .where('order_id', '=', orderId)
            .execute();
          expect(await ledger.reconcile()).toEqual([
            expect.objectContaining({ order_id: orderId, consistent: false }),
          ]);
        } finally {
          await db
            .updateTable('platform_income_ledger')
            .set({ amount: outcome.fee })
            .where('order_id', '=', orderId)
            .execute();
        }
      }
    }
    expect(await wallet(buyer)).toMatchObject({ balance: 6553, frozen: 0 });
    expect(await wallet(expert)).toMatchObject({ balance: 2759, frozen: 0 });
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('retains funds on approval, returns rejected funds, and releases frozen balance after payout', async () => {
    const user = await register(randomUUID());
    await fund(user, 20000n);
    const payload = {
      amount: 5000,
      channel: 'bank',
      account_info: { name: '测试账户', account: 'm7-bank' },
    };
    const create = async () =>
      (await idempotent(user, 'me/withdrawals', 'create:withdrawal', payload).expect(201)).body.data
        .id;
    const update = async (id: string, status: string, reason?: string) => {
      const result = await api()
        .post(`${root}/admin/finance/withdrawals/${id}/review`)
        .set(admin('finance'))
        .send({ status, reason })
        .expect(200);
      expect(observed(result, `withdraw_${status}`)).toMatchObject({ status });
    };

    const first = await create();
    expect(await wallet(user)).toMatchObject({ balance: 15000, frozen: 5000 });
    await update(first, 'approved');
    expect(await wallet(user)).toMatchObject({ balance: 15000, frozen: 5000 });
    const second = await create();
    expect(await wallet(user)).toMatchObject({ balance: 10000, frozen: 10000 });
    await update(second, 'rejected', `测试驳回 ${fakeId}`);
    expect(await wallet(user)).toMatchObject({ balance: 15000, frozen: 5000 });
    await update(first, 'paying');
    await update(first, 'succeeded');
    expect(await wallet(user)).toMatchObject({ balance: 15000, frozen: 0 });
    const third = await create();
    await update(third, 'approved');
    await update(third, 'paying');
    await update(third, 'failed', '收款账户无效');
    expect(await wallet(user)).toMatchObject({ balance: 15000, frozen: 0 });
    expect(await ledger.reconcile()).toEqual([]);
  });

  it('audits every successful admin write and never stores a plaintext ID in the log', async () => {
    const user = await register(fakeId);
    const audit = await db
      .insertInto('content_audits')
      .values({
        biz_type: 'nickname',
        biz_id: user.user_id,
        content_type: 'text',
        content_ref: '已通过测试昵称',
        machine_result: 'review',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const review = await api()
      .post(`${root}/admin/moderation/${audit.id}/resolve`)
      .set(admin('reviewer'))
      .send({ decision: 'pass' })
      .expect(200);
    observed(review, 'moderate');
    const users = await api()
      .get(`${root}/admin/users`)
      .query({ q: '已通过测试昵称' })
      .set(admin('support'))
      .expect(200);
    expect(users.body.data.items).toContainEqual(
      expect.objectContaining({ id: user.user_id, nickname: '已通过测试昵称' }),
    );

    await fund(user, 2000n);
    const category = await db
      .selectFrom('skill_categories')
      .select('id')
      .where('name', '=', '摄影服务')
      .executeTakeFirstOrThrow();
    const anon = await idempotent(user, 'demands', 'create:demand', {
      category_id: category.id,
      theme: '后台匿名流水测试',
      budget: 1400,
      service_mode: 'online',
      meeting_time: new Date(Date.now() + 7200000).toISOString(),
      is_anonymous: true,
      channel: 'balance',
    }).expect(201);
    const walletCsv = observed(
      await api()
        .post(`${root}/admin/finance/ledger/wallet/export`)
        .set(admin('finance'))
        .send({})
        .expect(200),
      'export_ledger',
    ).csv as string;
    const ledgerRow = walletCsv
      .split('\n')
      .find((line) => line.includes(`"pay_with_balance","demand","${anon.body.data.id}"`));
    expect(ledgerRow?.split(',')[1]).toBe('""');
    await api()
      .post(`${root}/demands/${anon.body.data.id}/close`)
      .set(bearer(user.access_token))
      .send({})
      .expect(200);

    for (const banned of [true, false]) {
      const result = await api()
        .post(`${root}/admin/users/${user.user_id}/ban`)
        .set(admin('support'))
        .send({ banned })
        .expect(200);
      expect(observed(result, banned ? 'ban' : 'unban').status).toBe(banned ? 'banned' : 'active');
      await api().get(`${root}/me/wallet`).set(bearer(user.access_token)).expect(401);
    }
    const identity = await api()
      .get(`${root}/admin/users/${user.user_id}/identity`)
      .set(admin('support'))
      .expect(200);
    expect(identity.header['cache-control']).toBe('no-store');
    expect(observed(identity, 'view_identity')).toMatchObject({
      real_name: '测**',
      id_card: '**************123X',
    });
    expect(identity.text).not.toContain(fakeId);

    const reason = await db.selectFrom('report_reasons').select('id').executeTakeFirstOrThrow();
    const report = await db
      .insertInto('reports')
      .values({
        reporter_id: user.user_id,
        target_type: 'user',
        target_id: user.user_id,
        reason_id: reason.id,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    observed(
      await api()
        .post(`${root}/admin/reports/${report.id}/resolve`)
        .set(admin('support'))
        .send({ status: 'invalid', reason: `处理说明 ${fakeId}` })
        .expect(200),
      'report_resolve',
    );

    const key = `m7_${randomUUID().replaceAll('-', '')}`;
    configKeys.push(key);
    observed(
      await api()
        .post(`${root}/admin/catalog/configs`)
        .set(admin('admin'))
        .send({ values: { key, value: { enabled: false } } })
        .expect(201),
      'catalog_create',
    );
    observed(
      await api()
        .put(`${root}/admin/catalog/configs/${key}`)
        .set(admin('admin'))
        .send({ values: { value: { enabled: true } } })
        .expect(200),
      'catalog_update',
    );
    const exported = await api()
      .post(`${root}/admin/finance/ledger/platform/export`)
      .set(admin('finance'))
      .send({})
      .expect(200);
    expect(observed(exported, 'export_ledger').csv).toMatch(/^order_id,amount,created_at/);
    observed(
      await api().post(`${root}/admin/auth/logout`).set(admin('reviewer')).send({}).expect(200),
      'logout',
    );
    await api().get(`${root}/admin/auth/me`).set(admin('reviewer')).expect(401);

    const logs = await db
      .selectFrom('admin_audit_logs')
      .selectAll()
      .where('request_id', 'in', requestIds)
      .execute();
    expect(Object.fromEntries(logs.map((row) => [row.request_id, row.action]))).toEqual(events);
    expect(JSON.stringify(logs)).not.toContain(fakeId);
    expect(JSON.stringify(logs)).not.toMatch(/\b\d{17}[\dXx]\b/);
    await api().get(`${root}/admin/audit-logs`).set(admin('support')).expect(403);
  });
});
