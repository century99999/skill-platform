import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { createRequire } from 'node:module';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const load = createRequire(import.meta.url);
const { createApp } = load('../dist/app.js') as typeof import('../src/app');
const { Database } = load('../dist/common/database.js') as typeof import('../src/common/database');
const { RedisConnection } = load('../dist/common/redis.js') as typeof import('../src/common/redis');
const { hashField } = load(
  '../dist/common/field-crypto.js',
) as typeof import('../src/common/field-crypto');

const root = '/api/v1';
const path = `${root}/identity`;
type Session = { user_id: string; access_token: string };

let nextCardSerial = randomInt(100, 990);

function syntheticCard(year = 1996) {
  const base = ['990000', String(year), '01', '20', nextCardSerial++].join('');
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checksum = Array.from(base).reduce(
    (sum, digit, index) => sum + Number(digit) * weights[index],
    0,
  );
  return base + '10X98765432'[checksum % 11];
}

describe('M2 Identity', () => {
  const previousUrl = process.env.REDIS_URL;
  const previousSecret = process.env.FACE_CALLBACK_SECRET;
  const signatureKey = randomBytes(32);
  const userIds: string[] = [];
  let app: INestApplication;
  let db: InstanceType<typeof Database>;

  beforeAll(async () => {
    const testRedis = new URL(previousUrl!);
    testRedis.pathname = '/14';
    process.env.REDIS_URL = testRedis.toString();
    process.env.FACE_CALLBACK_SECRET = signatureKey.toString('hex');
    app = await createApp();
    await app.init();
    db = app.get(Database);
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
      if (db && userIds.length) {
        await db.transaction().execute(async (tx) => {
          await tx
            .deleteFrom('content_audits')
            .where('biz_type', '=', 'certification')
            .where(
              'biz_id',
              'in',
              tx.selectFrom('user_certifications').select('id').where('user_id', 'in', userIds),
            )
            .execute();
          await tx.deleteFrom('user_certifications').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('identity_verifications').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('refresh_tokens').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('user_grades').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('user_settings').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('wallets').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('users').where('id', 'in', userIds).execute();
        });
      }
    } finally {
      if (previousUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previousUrl;
      if (previousSecret === undefined) delete process.env.FACE_CALLBACK_SECRET;
      else process.env.FACE_CALLBACK_SECRET = previousSecret;
      await app?.close();
    }
  });

  const api = () => request(app.getHttpServer());
  const bearer = (user: Session) => `Bearer ${user.access_token}`;

  async function register() {
    const phone = `199${randomInt(10000000, 100000000)}`;
    await api().post(`${root}/auth/sms-code`).send({ phone, scene: 'login' }).expect(200);
    const login = await api()
      .post(`${root}/auth/login/sms`)
      .send({ phone, code: '123456' })
      .expect(200);
    const user = login.body.data as Session;
    userIds.push(user.user_id);
    return user;
  }

  async function start(user: Session, idCard: string, realName = '集成测试') {
    const pending = await api()
      .post(`${path}/face/start`)
      .set('Authorization', bearer(user))
      .send({ real_name: realName, id_card: idCard })
      .expect(200);
    return pending.body.data.biz_token as string;
  }

  const finish = (user: Session, bizToken: string, extra: Record<string, unknown> = {}) =>
    api()
      .post(`${path}/face/finish`)
      .set('Authorization', bearer(user))
      .send({ biz_token: bizToken, ...extra });

  it('ignores client success and passes or fails only according to the provider result', async () => {
    const user = await register();
    const card = syntheticCard();
    const token = await start(user, card, '测试失败');
    const response = await finish(user, token, { isSuccess: true, liveRate: 100 }).expect(200);
    expect(response.body.data.status).toBe('failed');
    const record = await db
      .selectFrom('identity_verifications')
      .select(['id_card_enc', 'real_name_enc', 'id_card_hash', 'status', 'liveness_score'])
      .where('biz_token', '=', token)
      .executeTakeFirstOrThrow();
    expect(record.status).toBe('failed');
    expect(record.liveness_score).toBeNull();
    expect(record.id_card_hash === hashField('id-card', card)).toBe(true);
    expect(record.id_card_enc.startsWith('v1.') && record.real_name_enc.startsWith('v1.')).toBe(
      true,
    );
    expect(record.id_card_enc.includes(card)).toBe(false);
  });

  it('allows one successful account for the same document across concurrent finishes', async () => {
    const left = await register();
    const right = await register();
    const card = syntheticCard();
    const [leftToken, rightToken] = await Promise.all([start(left, card), start(right, card)]);
    await finish(right, leftToken).expect(400);
    const results = await Promise.all([
      finish(left, leftToken).expect(200),
      finish(right, rightToken).expect(200),
    ]);
    expect(results.map((result) => result.body.data.status).sort()).toEqual(['failed', 'passed']);
    const accepted = await db
      .selectFrom('identity_verifications')
      .select('id')
      .where('id_card_hash', '=', hashField('id-card', card))
      .where('status', '=', 'passed')
      .execute();
    expect(accepted).toHaveLength(1);
  });

  it('rejects underage applications and protects verified-only qualification submission', async () => {
    const user = await register();
    await api().get(`${path}/status`).expect(401);
    const status = await api().get(`${path}/status`).set('Authorization', bearer(user)).expect(200);
    expect(status.body.data.real_name.status).toBe('unverified');
    const age = await api()
      .post(`${path}/face/start`)
      .set('Authorization', bearer(user))
      .send({ real_name: '年龄测试', id_card: syntheticCard(new Date().getUTCFullYear() - 12) })
      .expect(403);
    expect(age.body.code).toBe(40301);
    const unverified = await api()
      .post(`${path}/certifications`)
      .set('Authorization', bearer(user))
      .send({
        cert_type: 'qualification',
        title: '测试资质',
        proof_url: 'https://example.test/proof.png',
      })
      .expect(403);
    expect(unverified.body.code).toBe(40301);
  });

  it('validates the provider callback signature and processes repeated notices idempotently', async () => {
    const user = await register();
    const token = await start(user, syntheticCard());
    const body = JSON.stringify({ biz_token: token, isSuccess: false });
    const signature = createHmac('sha256', signatureKey).update(body).digest('hex');
    const callback = () =>
      api().post(`${path}/face/callback`).set('Content-Type', 'application/json').send(body);
    await callback().set('X-Face-Signature', '0'.repeat(64)).expect(401);
    const accepted = await callback().set('X-Face-Signature', signature).expect(200);
    expect(accepted.body.data.status).toBe('passed');
    const repeated = await callback().set('X-Face-Signature', signature).expect(200);
    expect(repeated.body.data).toEqual(accepted.body.data);
    const status = await api().get(`${path}/status`).set('Authorization', bearer(user)).expect(200);
    expect(status.body.data.face.status).toBe('passed');
  });

  it('isolates face completion and qualification lists and rejects client-supplied owners', async () => {
    const [owner, outsider] = await Promise.all([register(), register()]);
    const token = await start(owner, syntheticCard());
    const otherToken = await start(outsider, syntheticCard());
    await finish(outsider, token).expect(400);
    await finish(owner, token).expect(200);
    await finish(outsider, otherToken).expect(200);
    const proof = {
      cert_type: 'qualification',
      title: '隔离测试资质',
      proof_url: 'https://example.test/only.png',
    };
    await api()
      .post(`${path}/certifications`)
      .set('Authorization', bearer(owner))
      .send(proof)
      .expect(201);
    const history = await api()
      .get(`${path}/certifications`)
      .set('Authorization', bearer(outsider))
      .expect(200);
    expect(history.body.data).not.toContainEqual(expect.objectContaining({ title: proof.title }));
    const forced = await api()
      .post(`${path}/certifications`)
      .set('Authorization', bearer(outsider))
      .send({ ...proof, title: '外部用户资质', user_id: owner.user_id })
      .expect(201);
    const saved = await db
      .selectFrom('user_certifications')
      .select('user_id')
      .where('id', '=', forced.body.data.id)
      .executeTakeFirstOrThrow();
    expect(saved.user_id).toBe(outsider.user_id);
    for (const route of ['status', 'certifications']) {
      const own = await api()
        .get(`${path}/${route}`)
        .set('Authorization', bearer(outsider))
        .expect(200);
      const override = await api()
        .get(`${path}/${route}`)
        .set('Authorization', bearer(outsider))
        .query({ user_id: owner.user_id })
        .expect(200);
      expect(override.body.data).toEqual(own.body.data);
    }
  });

  it('lists qualification submissions and writes a pending manual audit in the same transaction', async () => {
    const user = await register();
    const token = await start(user, syntheticCard());
    await finish(user, token).expect(200);
    const proof = {
      cert_type: 'qualification',
      title: '集成测试资质',
      proof_url: 'https://example.test/proof.png',
    };
    const submitted = await api()
      .post(`${path}/certifications`)
      .set('Authorization', bearer(user))
      .send(proof)
      .expect(201);
    expect(submitted.body.data.status).toBe('pending');
    const record = await db
      .selectFrom('content_audits')
      .select(['machine_result', 'manual_result'])
      .where('biz_type', '=', 'certification')
      .where('biz_id', '=', submitted.body.data.id)
      .executeTakeFirstOrThrow();
    expect(record).toEqual({ machine_result: 'review', manual_result: null });
    const history = await api()
      .get(`${path}/certifications`)
      .set('Authorization', bearer(user))
      .expect(200);
    expect(history.body.data).toContainEqual(
      expect.objectContaining({ title: proof.title, status: 'pending' }),
    );
  });

  it('publishes all Identity operations, including the H5 redirect, in Swagger', async () => {
    const document = await api().get('/api/docs-json').expect(200);
    const operations = Object.entries(document.body.paths)
      .filter(([route]) => route.startsWith(path))
      .flatMap(([, value]) => Object.keys(value as object));
    expect(operations).toHaveLength(7);
    expect(document.body.paths[`${path}/face/redirect`]).toHaveProperty('get');
    expect(Object.keys(document.body.components.schemas.FaceFinishDto.properties)).toEqual([
      'biz_token',
    ]);
  });
});
