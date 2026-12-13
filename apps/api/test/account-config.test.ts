import { createHash, createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { INestApplication } from '@nestjs/common';
import type { Test } from 'supertest';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const load = createRequire(import.meta.url);
const { createApp } = load('../dist/app.js') as typeof import('../src/app');
const { Database } = load('../dist/common/database.js') as typeof import('../src/common/database');
const { RedisConnection } = load('../dist/common/redis.js') as typeof import('../src/common/redis');
const { DeletionService } = load(
  '../dist/modules/account/deletion.service.js',
) as typeof import('../src/modules/account/deletion.service');
const { hashField } = load(
  '../dist/common/field-crypto.js',
) as typeof import('../src/common/field-crypto');

const prefix = '/api/v1';
const code = '123456';
const phone = () => `199${randomInt(10000000, 100000000)}`;
type Tokens = {
  user_id: string;
  access_token: string;
  refresh_token: string;
  expires_in: number;
  refresh_expires_in: number;
};
type Credentials = {
  endpoint: string;
  bucket: string;
  region: string;
  prefix: string;
  expires_at: string;
  access_key_id: string;
  secret_access_key: string;
  session_token: string;
};

describe('M1 Account and Config', () => {
  let app: INestApplication;
  let db: InstanceType<typeof Database>;
  let redis: InstanceType<typeof RedisConnection>;
  const userIds: string[] = [];
  const orderIds: string[] = [];
  const skillIds: string[] = [];
  const bannerIds: number[] = [];
  const versionIds: number[] = [];
  const feedbackIds: string[] = [];
  const originalRedisUrl = process.env.REDIS_URL;

  beforeAll(async () => {
    const testRedisUrl = new URL(originalRedisUrl!);
    testRedisUrl.pathname = '/15';
    process.env.REDIS_URL = testRedisUrl.toString();
    app = await createApp();
    await app.init();
    db = app.get(Database);
    redis = app.get(RedisConnection);
    const hour = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 13);
    const testAddresses = ['::ffff:127.0.0.1', '127.0.0.1', '::1'];
    await redis.del(
      ...testAddresses.map((ip) => `sms:hour:${hour}:${hashField('request-ip', ip)}`),
    );
  });

  afterAll(async () => {
    try {
      if (!db) return;
      if (orderIds.length) await db.deleteFrom('orders').where('id', 'in', orderIds).execute();
      if (skillIds.length) await db.deleteFrom('skills').where('id', 'in', skillIds).execute();
      if (bannerIds.length) await db.deleteFrom('banners').where('id', 'in', bannerIds).execute();
      if (versionIds.length)
        await db.deleteFrom('app_versions').where('id', 'in', versionIds).execute();
      if (feedbackIds.length)
        await db.deleteFrom('feedbacks').where('id', 'in', feedbackIds).execute();
      if (userIds.length) {
        await db.transaction().execute(async (tx) => {
          await tx
            .deleteFrom('content_audits')
            .where('biz_type', '=', 'upload')
            .where('biz_id', 'in', userIds)
            .execute();
          await tx.deleteFrom('account_deletions').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('refresh_tokens').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('user_oauth').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('user_task_records').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('user_grades').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('user_settings').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('wallets').where('user_id', 'in', userIds).execute();
          await tx.deleteFrom('users').where('id', 'in', userIds).execute();
        });
      }
    } finally {
      if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = originalRedisUrl;
      await app?.close();
    }
  });

  const api = () => request(app.getHttpServer());
  const authenticated = (test: Test, token: Tokens) =>
    test.set('Authorization', `Bearer ${token.access_token}`);
  const sendSms = (number: string, scene: string) =>
    api().post(`${prefix}/auth/sms-code`).send({ phone: number, scene });
  const clearCooldown = (number: string) => redis.del(`sms:cooldown:${hashField('phone', number)}`);

  async function register(number = phone()) {
    await sendSms(number, 'login').expect(200);
    const signed = await api()
      .post(`${prefix}/auth/login/sms`)
      .send({ phone: number, code })
      .expect(200);
    const tokens = signed.body.data as Tokens;
    userIds.push(tokens.user_id);
    return tokens;
  }

  it('rejects a missing CAPTCHA at the HTTP guard in Tencent mode', async () => {
    const { AccountProviders, TencentDeviceRiskProvider } = load(
      '../dist/providers/account.providers.js',
    ) as typeof import('../src/providers/account.providers');
    const { TencentApi } = load(
      '../dist/providers/tencent-api.js',
    ) as typeof import('../src/providers/tencent-api');
    const providers = app.get(AccountProviders);
    const previous = providers.deviceRisk;
    try {
      Object.assign(providers, {
        deviceRisk: new TencentDeviceRiskProvider(
          '123456789',
          'fixture',
          new TencentApi({ id: 'fixture', key: 'fixture' }),
        ),
      });
      const result = await api()
        .post(prefix + '/auth/sms-code')
        .send({ phone: phone(), scene: 'login' })
        .expect(403);
      expect(result.body.code).toBe(40303);
    } finally {
      Object.assign(providers, { deviceRisk: previous });
    }
  });

  it('registers from SMS, consumes the code and returns profile and grade data', async () => {
    const number = phone();
    const user = await register(number);
    expect(user.expires_in).toBe(7200);
    expect(user.refresh_expires_in).toBe(2592000);
    const record = await db
      .selectFrom('users')
      .select(['phone_enc', 'phone_hash'])
      .where('id', '=', user.user_id)
      .executeTakeFirstOrThrow();
    expect(record.phone_enc).toMatch(/^v1\./);
    expect(record.phone_hash).toBe(hashField('phone', number));
    const me = await authenticated(api().get(`${prefix}/account/me`), user).expect(200);
    expect(me.body.data).toMatchObject({
      id: user.user_id,
      profile_initialized: false,
      is_verified: false,
      grade: { level: 0 },
    });
    expect(me.body.data.phone_enc).toBeUndefined();
    const used = await api()
      .post(`${prefix}/auth/login/sms`)
      .send({ phone: number, code })
      .expect(400);
    expect(used.body.code).toBe(40001);
  });

  it('limits the same phone across SMS scenes for 60 seconds', async () => {
    const number = phone();
    await sendSms(number, 'register').expect(200);
    const limited = await sendSms(number, 'reset').expect(429);
    expect(limited.body.code).toBe(42901);
    const ttl = await redis.ttl(`sms:cooldown:${hashField('phone', number)}`);
    expect(ttl).toBeGreaterThanOrEqual(58);
    expect(ttl).toBeLessThanOrEqual(60);
  });

  it('rotates refresh tokens once under concurrency and rejects revoked tokens', async () => {
    const user = await register();
    const refresh = () =>
      api().post(`${prefix}/auth/refresh`).send({ refresh_token: user.refresh_token });
    const rotations = await Promise.all([refresh(), refresh()]);
    expect(rotations.map(({ status }) => status).sort()).toEqual([200, 401]);
    const next = rotations.find(({ status }) => status === 200)!.body.data as Tokens;
    await authenticated(api().get(`${prefix}/account/me`), user).expect(401);
    await authenticated(api().post(`${prefix}/auth/logout`), next).expect(200);
    const revoked = await api()
      .post(`${prefix}/auth/refresh`)
      .send({ refresh_token: next.refresh_token })
      .expect(401);
    expect(revoked.body.code).toBe(40101);
    await authenticated(api().get(`${prefix}/account/me`), next).expect(401);
  });

  it('sets profile and password, changes phone with both codes, then resets the password', async () => {
    const initial = phone();
    const replacement = phone();
    const user = await register(initial);
    const profile = await authenticated(api().post(`${prefix}/account/profile/init`), user)
      .send({ nickname: '集成用户', gender: 0, birthday: '1996-01-20' })
      .expect(200);
    expect(profile.body.data).toMatchObject({
      nickname: '集成用户',
      profile_initialized: true,
      birthday: '1996-01-20',
    });
    await clearCooldown(initial);
    await sendSms(initial, 'reset').expect(200);
    await authenticated(api().put(`${prefix}/account/password`), user)
      .send({ code, new_password: 'IntegrationOnly123' })
      .expect(200);
    await api()
      .post(`${prefix}/auth/login/password`)
      .send({ phone: initial, password: 'IntegrationOnly123' })
      .expect(200);

    await clearCooldown(initial);
    await sendSms(initial, 'change_phone').expect(200);
    await sendSms(replacement, 'change_phone').expect(200);
    await authenticated(api().put(`${prefix}/account/phone`), user)
      .send({ old_code: code, new_phone: replacement, new_code: '999999' })
      .expect(400);
    await authenticated(api().put(`${prefix}/account/phone`), user)
      .send({ old_code: code, new_phone: replacement, new_code: code })
      .expect(200);
    await api()
      .post(`${prefix}/auth/login/password`)
      .send({ phone: initial, password: 'IntegrationOnly123' })
      .expect(401);

    await clearCooldown(replacement);
    await sendSms(replacement, 'reset').expect(200);
    await api()
      .post(`${prefix}/account/password/reset`)
      .send({ phone: replacement, code, new_password: 'IntegrationReset123' })
      .expect(200);
    await authenticated(api().get(`${prefix}/account/me`), user).expect(401);
    await api()
      .post(`${prefix}/auth/login/password`)
      .send({ phone: replacement, password: 'IntegrationReset123' })
      .expect(200);
  });

  it('binds a simulated OAuth login to a verified phone and rejects bind replay', async () => {
    const proof = `mock-open-id:${randomUUID()}`;
    const number = phone();
    const first = await api().post(`${prefix}/auth/login/wechat`).send({ code: proof }).expect(200);
    expect(first.body.data.need_bind_phone).toBe(true);
    await sendSms(number, 'register').expect(200);
    const body = { bind_token: first.body.data.bind_token, phone: number, sms_code: code };
    const bound = await api().post(`${prefix}/auth/login/wechat`).send(body).expect(200);
    const userId = bound.body.data.user_id as string;
    userIds.push(userId);
    await api().post(`${prefix}/auth/login/wechat`).send(body).expect(401);
    const later = await api().post(`${prefix}/auth/login/wechat`).send({ code: proof }).expect(200);
    expect(later.body.data.user_id).toBe(userId);
    const apple = await api()
      .post(`${prefix}/auth/login/apple`)
      .send({ identity_token: proof })
      .expect(200);
    expect(apple.body.data.need_bind_phone).toBe(true);
  });

  it('rejects account deletion when an order is in progress', async () => {
    const number = phone();
    const user = await register(number);
    const expert = await db
      .selectFrom('users')
      .select('id')
      .where('nickname', '=', '开发测试达人')
      .executeTakeFirstOrThrow();
    const category = await db
      .selectFrom('skill_categories')
      .select('id')
      .where('name', '=', '面试辅导')
      .executeTakeFirstOrThrow();
    const skill = await db
      .insertInto('skills')
      .values({
        user_id: expert.id,
        category_id: category.id,
        title: '集成测试技能',
        description: '',
        price: 3000,
        price_unit: 'hour',
        service_modes: ['online'],
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    skillIds.push(skill.id);
    const order = await db
      .insertInto('orders')
      .values({
        order_no: `test-${randomUUID()}`,
        source: 'skill',
        skill_id: skill.id,
        buyer_id: user.user_id,
        expert_id: expert.id,
        service_mode: 'online',
        unit_price: 3000,
        total_amount: 3000,
        platform_fee_rate: '0.2',
        service_start_at: new Date(Date.now() + 3600000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    orderIds.push(order.id);

    await clearCooldown(number);
    await sendSms(number, 'delete').expect(200);
    const blocked = await authenticated(api().post(`${prefix}/account/deletion`), user)
      .send({ code })
      .expect(409);
    expect(blocked.body).toMatchObject({ code: 40901, message: expect.stringContaining('进行中') });
  });

  it('supports a seven-day cooling period, cancellation and due anonymization', async () => {
    const number = phone();
    const user = await register(number);
    async function requestDeletion() {
      await clearCooldown(number);
      await sendSms(number, 'delete').expect(200);
      return authenticated(api().post(`${prefix}/account/deletion`), user)
        .send({ code, reason: '集成测试' })
        .expect(200);
    }

    const scheduled = await requestDeletion();
    const delta = Date.parse(scheduled.body.data.execute_at) - Date.now();
    expect(delta).toBeGreaterThan(7 * 86400000 - 10000);
    expect(delta).toBeLessThanOrEqual(7 * 86400000);
    await authenticated(api().delete(`${prefix}/account/deletion`), user).expect(200);

    await requestDeletion();
    await db
      .updateTable('account_deletions')
      .set({ execute_at: new Date('1970-01-01T00:00:00Z') })
      .where('user_id', '=', user.user_id)
      .where('status', '=', 'pending')
      .execute();
    const maintenance = app.get(DeletionService);
    await maintenance.executeDue(new Date('1971-01-01T00:00:00Z'));
    const record = await db
      .selectFrom('users')
      .select(['status', 'nickname', 'phone_hash'])
      .where('id', '=', user.user_id)
      .executeTakeFirstOrThrow();
    expect(record).toMatchObject({ status: 'deleted', nickname: '已注销用户' });
    expect(record.phone_hash === hashField('phone', number)).toBe(false);
    await authenticated(api().get(`${prefix}/account/me`), user).expect(401);
  });

  it('serves config, cities, active city banners, version checks and agreement metadata', async () => {
    const config = await api().get(`${prefix}/config`).expect(200);
    expect(config.body.data).toMatchObject({
      platform_fee_rate: 0.2,
      feature_flags: { discover: false },
    });
    expect(config.body.data.request_signing_secret).toBeUndefined();
    const cities = await api().get(`${prefix}/cities`).expect(200);
    expect(cities.body.data).toContainEqual(
      expect.objectContaining({ code: '310100', is_open: true }),
    );

    const start = new Date(Date.now() - 60000);
    const end = new Date(Date.now() + 60000);
    const markers = ['national', 'shanghai', 'beijing', 'expired'].map(
      (value) => `https://example.test/${value}-${randomUUID()}.jpg`,
    );
    const banners = await db
      .insertInto('banners')
      .values([
        { position: 'home_top', image_url: markers[0], start_at: start, end_at: end },
        {
          position: 'home_top',
          image_url: markers[1],
          start_at: start,
          end_at: end,
          city_code: '310100',
        },
        {
          position: 'home_top',
          image_url: markers[2],
          start_at: start,
          end_at: end,
          city_code: '110100',
        },
        {
          position: 'home_top',
          image_url: markers[3],
          start_at: new Date(Date.now() - 120000),
          end_at: start,
        },
      ])
      .returning('id')
      .execute();
    bannerIds.push(...banners.map(({ id }) => id));
    const banner = await api()
      .get(`${prefix}/banners`)
      .query({ position: 'home_top', city_code: '310100' })
      .expect(200);
    const visible = banner.body.data.map((row: { image_url: string }) => row.image_url);
    expect(visible).toEqual(expect.arrayContaining(markers.slice(0, 2)));
    expect(visible).not.toContain(markers[2]);
    expect(visible).not.toContain(markers[3]);

    const build = randomInt(1000000000, 2000000000);
    const releases = await db
      .insertInto('app_versions')
      .values([
        { platform: 'ios', version: '1.1.0', build, force_update: true },
        { platform: 'ios', version: '1.2.0', build: build + 1 },
      ])
      .returning('id')
      .execute();
    versionIds.push(...releases.map(({ id }) => id));
    const version = await api()
      .get(`${prefix}/app/version`)
      .query({ platform: 'ios', build: build - 1 })
      .expect(200);
    expect(version.body.data).toMatchObject({
      update_available: true,
      force_update: true,
      latest: { build: build + 1 },
    });
    const agreement = await api().get(`${prefix}/agreements/privacy`).expect(200);
    expect(agreement.body.data).toMatchObject({ type: 'privacy', title: '隐私政策' });
  });

  it('stores feedback anonymously or with the authenticated user and encrypts contact details', async () => {
    const user = await register();
    const body = { category: '功能', content: '集成反馈', contact: 'integration@example.test' };
    for (const actor of [undefined, user]) {
      const pending = api().post(`${prefix}/feedbacks`).send(body);
      const response = await (actor ? authenticated(pending, actor) : pending).expect(201);
      const id = response.body.data.id as string;
      feedbackIds.push(id);
      const saved = await db
        .selectFrom('feedbacks')
        .select(['user_id', 'contact'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      expect(saved.user_id).toBe(actor?.user_id ?? null);
      expect(saved.contact).toMatch(/^v1\./);
    }
  });

  it('issues real MinIO credentials restricted to one prefix and audits the uploaded object', async () => {
    const user = await register();
    await api().get(`${prefix}/upload/credentials`).expect(401);
    const response = await authenticated(api().get(`${prefix}/upload/credentials`), user).expect(
      200,
    );
    const credentials = response.body.data as Credentials;
    expect(response.headers['cache-control']).toBe('no-store');
    expect(credentials.prefix.startsWith(`uploads/${user.user_id}/`)).toBe(true);
    expect(Date.parse(credentials.expires_at) - Date.now()).toBeGreaterThan(880000);
    const options = {
      endpoint: credentials.endpoint,
      region: credentials.region,
      forcePathStyle: true,
      maxAttempts: 1,
    };
    const scoped = new S3Client({
      ...options,
      credentials: {
        accessKeyId: credentials.access_key_id,
        secretAccessKey: credentials.secret_access_key,
        sessionToken: credentials.session_token,
      },
    });
    const root = new S3Client({
      ...options,
      credentials: {
        accessKeyId: process.env.MINIO_ROOT_USER!,
        secretAccessKey: process.env.MINIO_ROOT_PASSWORD!,
      },
    });
    const key = `${credentials.prefix}tiny.png`;
    const denied = `uploads/${user.user_id}/${randomUUID()}/denied.png`;
    const put = (Key: string) =>
      new PutObjectCommand({
        Bucket: credentials.bucket,
        Key,
        ContentType: 'image/png',
        Body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+as2sAAAAASUVORK5CYII=',
          'base64',
        ),
      });
    try {
      await scoped.send(put(key));
      let outOfScopeStatus: number | undefined;
      try {
        await scoped.send(put(denied));
      } catch (error) {
        outOfScopeStatus = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode;
      }
      expect(outOfScopeStatus).toBe(403);
      const url = `${credentials.endpoint}/${credentials.bucket}/${key}`;
      const audited = await authenticated(api().post(`${prefix}/upload/audit`), user)
        .send({ biz_type: 'avatar', url })
        .expect(201);
      expect(audited.body.data.status).toBe('approved');
    } finally {
      for (const Key of [key, denied])
        await root.send(new DeleteObjectCommand({ Bucket: credentials.bucket, Key }));
      scoped.destroy();
      root.destroy();
    }
  });

  it('rejects replayed application request signatures when signing is enabled', async () => {
    const previousMode = process.env.REQUEST_SIGNING_MODE;
    const previousSecret = process.env.REQUEST_SIGNING_SECRET;
    const secret = randomBytes(32);
    process.env.REQUEST_SIGNING_MODE = 'required';
    process.env.REQUEST_SIGNING_SECRET = secret.toString('hex');
    let signedApp: INestApplication | undefined;
    try {
      signedApp = await createApp();
      await signedApp.init();
      const client = request(signedApp.getHttpServer());
      const path = `${prefix}/config`;
      await client.get(path).expect(401);
      const stamp = String(Math.floor(Date.now() / 1000));
      const nonce = randomUUID();
      const body = createHash('sha256').update('').digest('hex');
      const signature = createHmac('sha256', secret)
        .update(['GET', path, stamp, nonce, body].join('\n'))
        .digest('hex');
      const signed = () =>
        client.get(path).set('X-Timestamp', stamp).set('X-Nonce', nonce).set('X-Sign', signature);
      await signed().expect(200);
      await signed().expect(401);
    } finally {
      if (previousMode === undefined) delete process.env.REQUEST_SIGNING_MODE;
      else process.env.REQUEST_SIGNING_MODE = previousMode;
      if (previousSecret === undefined) delete process.env.REQUEST_SIGNING_SECRET;
      else process.env.REQUEST_SIGNING_SECRET = previousSecret;
      await signedApp?.close();
    }
  });

  it('lists all Account and Config operations in Swagger', async () => {
    const spec = await api().get('/api/docs-json').expect(200);
    const accountAndConfigPaths = Object.entries(spec.body.paths).filter(([, value]) =>
      Object.values(value as Record<string, { tags?: string[] }>).some((item) =>
        item.tags?.some((tag) => ['Account', 'Config'].includes(tag)),
      ),
    );
    expect(accountAndConfigPaths).toHaveLength(22);
    expect(spec.body.paths[`${prefix}/account/deletion`]).toMatchObject({
      post: expect.any(Object),
      delete: expect.any(Object),
    });
    expect(spec.body.components.schemas.SmsLoginDto.properties).toMatchObject({
      phone: expect.any(Object),
      code: expect.any(Object),
    });
  });
});
