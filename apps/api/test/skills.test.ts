import { randomInt, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const load = createRequire(import.meta.url);
const { createApp } = load('../dist/app.js') as typeof import('../src/app');
const { Database } = load('../dist/common/database.js') as typeof import('../src/common/database');
const { RedisConnection } = load('../dist/common/redis.js') as typeof import('../src/common/redis');
const { encryptField, hashField } = load(
  '../dist/common/field-crypto.js',
) as typeof import('../src/common/field-crypto');
const { SkillService } = load(
  '../dist/modules/mine/skill.service.js',
) as typeof import('../src/modules/mine/skill.service');
const root = '/api/v1';

type Session = { user_id: string; access_token: string };

describe('M3 Skills and Home', () => {
  let app: INestApplication;
  let db: InstanceType<typeof Database>;
  let service: InstanceType<typeof SkillService>;
  const previousUrl = process.env.REDIS_URL;
  const users: string[] = [];
  const skillIds: string[] = [];
  const demandIds: string[] = [];
  let defaultCategory: number;

  beforeAll(async () => {
    const redisUrl = new URL(previousUrl!);
    redisUrl.pathname = '/13';
    process.env.REDIS_URL = redisUrl.toString();
    app = await createApp();
    await app.init();
    db = app.get(Database);
    service = app.get(SkillService);
    defaultCategory = (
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
      if (!db || !users.length) return;
      await db.transaction().execute(async (tx) => {
        if (skillIds.length) {
          await tx
            .deleteFrom('content_audits')
            .where('biz_type', '=', 'skill')
            .where('biz_id', 'in', skillIds)
            .execute();
          await tx.deleteFrom('skills').where('id', 'in', skillIds).execute();
        }
        if (demandIds.length) await tx.deleteFrom('demands').where('id', 'in', demandIds).execute();
        await tx
          .deleteFrom('blocks')
          .where((eb) => eb.or([eb('blocker_id', 'in', users), eb('blocked_id', 'in', users)]))
          .execute();
        await tx.deleteFrom('user_locations').where('user_id', 'in', users).execute();
        await tx.deleteFrom('user_certifications').where('user_id', 'in', users).execute();
        await tx.deleteFrom('identity_verifications').where('user_id', 'in', users).execute();
        await tx.deleteFrom('refresh_tokens').where('user_id', 'in', users).execute();
        await tx.deleteFrom('user_grades').where('user_id', 'in', users).execute();
        await tx.deleteFrom('user_settings').where('user_id', 'in', users).execute();
        await tx.deleteFrom('wallets').where('user_id', 'in', users).execute();
        await tx.deleteFrom('users').where('id', 'in', users).execute();
      });
    } finally {
      if (previousUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previousUrl;
      await app?.close();
    }
  });

  const api = () => request(app.getHttpServer());
  const auth = (user: Session) => `Bearer ${user.access_token}`;

  async function register(verified = true) {
    const phone = `199${randomInt(10000000, 100000000)}`;
    await api().post(`${root}/auth/sms-code`).send({ phone, scene: 'login' }).expect(200);
    const login = await api()
      .post(`${root}/auth/login/sms`)
      .send({ phone, code: '123456' })
      .expect(200);
    const user = login.body.data as Session;
    users.push(user.user_id);
    if (verified) {
      const synthetic = `test-skill-${randomUUID()}`;
      await db
        .insertInto('identity_verifications')
        .values({
          user_id: user.user_id,
          provider: 'tencent_faceid',
          biz_token: synthetic,
          status: 'passed',
          id_card_enc: encryptField(synthetic),
          id_card_hash: hashField('id-card', synthetic),
          real_name_enc: encryptField('测试达人'),
          verified_at: new Date(),
        })
        .execute();
    }
    return user;
  }

  function form(title: string, options: Record<string, unknown> = {}) {
    return {
      title,
      description: '为初学者提供练习与指导',
      category_id: defaultCategory,
      price: 3600,
      price_unit: 'hour',
      service_modes: ['online'],
      ...options,
    };
  }

  async function createSkill(user: Session, title: string, options: Record<string, unknown> = {}) {
    const response = await api()
      .post(`${root}/me/skills`)
      .set('Authorization', auth(user))
      .send(form(title, options))
      .expect(201);
    const id = response.body.data.id as string;
    skillIds.push(id);
    return id;
  }

  const publish = (user: Session, id: string) =>
    service.review(id, { decision: 'pass' }, { ownerId: user.user_id });
  const location = (user: Session, lat: number, lng = 121.4737) =>
    api()
      .put(`${root}/me/location`)
      .set('Authorization', auth(user))
      .send({ lat, lng, city_code: '310100' });

  it('rejects onsite services for restricted categories and requires current approved qualifications', async () => {
    const user = await register();
    const restricted = await db
      .selectFrom('skill_categories')
      .select('id')
      .where('allow_onsite', '=', false)
      .executeTakeFirstOrThrow();
    const qualified = await db
      .selectFrom('skill_categories')
      .select('id')
      .where('need_qualification', '=', true)
      .executeTakeFirstOrThrow();
    const submit = (options: Record<string, unknown>) =>
      api()
        .post(`${root}/me/skills`)
        .set('Authorization', auth(user))
        .send(form('分类限制测试', options));
    const onsite = await submit({ category_id: restricted.id, service_modes: ['onsite'] }).expect(
      400,
    );
    expect(onsite.body.code).toBe(40001);
    const missing = await submit({ category_id: qualified.id }).expect(403);
    expect(missing.body.code).toBe(40302);
    await db
      .insertInto('user_certifications')
      .values({
        user_id: user.user_id,
        cert_type: 'qualification',
        title: '测试资质',
        status: 'approved',
      })
      .execute();
    await createSkill(user, '已审核资质课程', { category_id: qualified.id });

    const unverified = await register(false);
    const blocked = await api()
      .post(`${root}/me/skills`)
      .set('Authorization', auth(unverified))
      .send(form('未实名技能'))
      .expect(403);
    expect(blocked.body.code).toBe(40301);
  });

  it('runs the skill lifecycle and preserves older audit records', async () => {
    const user = await register();
    const headers = auth(user);
    const id = await createSkill(user, '审核运行测试');
    expect(
      (
        await service.review(
          id,
          { decision: 'block', reason: '资料不全' },
          { ownerId: user.user_id },
        )
      ).status,
    ).toBe('rejected');
    const submitted = await api()
      .put(`${root}/me/skills/${id}`)
      .set('Authorization', headers)
      .send(
        form('已补充的摄影技能', {
          media: [{ media_type: 'image', url: 'https://example.test/cover.jpg' }],
        }),
      )
      .expect(200);
    expect(submitted.body.data.status).toBe('reviewing');
    await api().get(`${root}/skills/${id}`).expect(400);
    expect((await publish(user, id)).status).toBe('online');

    const visible = await api().get(`${root}/skills/${id}`).expect(200);
    expect(visible.body.data).toMatchObject({
      id,
      price: 3600,
      title: '已补充的摄影技能',
      media: [expect.objectContaining({ media_type: 'image' })],
    });
    await api().post(`${root}/me/skills/${id}/offline`).set('Authorization', headers).expect(200);
    await api().get(`${root}/skills/${id}`).expect(400);
    await api().post(`${root}/me/skills/${id}/online`).set('Authorization', headers).expect(200);
    const primary = await api()
      .post(`${root}/me/skills/${id}/recommend`)
      .set('Authorization', headers)
      .expect(200);
    expect(primary.body.data.is_recommended).toBe(true);
    await api().delete(`${root}/me/skills/${id}`).set('Authorization', headers).expect(200);
    await api().get(`${root}/skills/${id}`).expect(400);
    const ownerList = await api()
      .get(`${root}/me/skills`)
      .set('Authorization', headers)
      .expect(200);
    expect(ownerList.body.data.items).toEqual([]);
    const audit = await db
      .selectFrom('content_audits')
      .select('manual_result')
      .where('biz_type', '=', 'skill')
      .where('biz_id', '=', id)
      .orderBy('id')
      .execute();
    expect(audit).toEqual([{ manual_result: 'block' }, { manual_result: 'pass' }]);
  });

  it('uses PostGIS to order nearby results, scopes cursors and estimates integer trip fees', async () => {
    const [near, far] = await Promise.all([register(), register()]);
    const [nearId, farId] = await Promise.all([
      createSkill(near, '青桥附近摄影', { service_modes: ['online', 'onsite'] }),
      createSkill(far, '南岸附近摄影'),
    ]);
    await Promise.all([publish(near, nearId), publish(far, farId)]);
    await location(near, 31.221).expect(200);
    await location(far, 31.241).expect(200);
    const cooldown = await location(far, 31.23).expect(429);
    expect(cooldown.body.code).toBe(42901);

    const pairs = { lat: 31.22, lng: 121.4737, radius_km: 4 };
    const native = await api()
      .get(`${root}/nearby/skills`)
      .query({ ...pairs, limit: 100 })
      .expect(200);
    const items = native.body.data.items.filter((row: { id: string }) =>
      [nearId, farId].includes(row.id),
    );
    expect(items.map((row: { id: string }) => row.id)).toEqual([nearId, farId]);
    expect(items[0].distance_m).toBeLessThan(items[1].distance_m);
    const person = await api()
      .get(`${root}/nearby/users`)
      .query({ ...pairs, limit: 100 })
      .expect(200);
    expect(
      person.body.data.items
        .filter((row: { id: string }) => [near.user_id, far.user_id].includes(row.id))
        .map((row: { id: string }) => row.id),
    ).toEqual([near.user_id, far.user_id]);

    const first = await api()
      .get(`${root}/nearby/skills`)
      .query({ ...pairs, limit: 1 })
      .expect(200);
    const nextCursor = first.body.data.next_cursor as string;
    expect(nextCursor).toEqual(expect.any(String));
    const second = await api()
      .get(`${root}/nearby/skills`)
      .query({ ...pairs, limit: 1, cursor: nextCursor })
      .expect(200);
    expect(second.body.data.items[0].id).not.toBe(first.body.data.items[0].id);
    await api()
      .get(`${root}/nearby/skills`)
      .query({ ...pairs, radius_km: 5, limit: 1, cursor: nextCursor })
      .expect(400);

    const picked = await api()
      .get(`${root}/skills/${nearId}`)
      .query({ lat: 31.22, lng: 121.4737 })
      .expect(200);
    expect(picked.body.data.can_visit).toBe(true);
    expect(Number.isSafeInteger(picked.body.data.estimated_trip_fee)).toBe(true);
    expect(picked.body.data.estimated_trip_fee).toBeGreaterThan(0);
  });

  it('returns the feed, applies public block filtering and supports trigram search', async () => {
    const [owner, viewer] = await Promise.all([register(), register(false)]);
    const marker = `青橘摄影${randomInt(100000, 1000000)}`;
    const id = await createSkill(owner, marker);
    await publish(owner, id);
    await location(owner, 31.21).expect(200);
    await db
      .updateTable('users')
      .set({ nickname: marker })
      .where('id', '=', owner.user_id)
      .execute();
    const demand = await db
      .insertInto('demands')
      .values({
        demand_no: `m3-fixture-${randomUUID()}`,
        publisher_id: owner.user_id,
        category_id: defaultCategory,
        theme: marker,
        is_anonymous: true,
        service_mode: 'online',
        status: 'open',
        budget: 10000,
        meeting_time: new Date(Date.now() + 7200000),
        expires_at: new Date(Date.now() + 3600000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    demandIds.push(demand.id);

    const q = marker.slice(0, -1);
    const [skill, user, requests, feed, hot] = await Promise.all([
      api().get(`${root}/search`).query({ q, type: 'skill' }).expect(200),
      api().get(`${root}/search`).query({ q, type: 'user' }).expect(200),
      api().get(`${root}/search`).query({ q, type: 'demand' }).expect(200),
      api().get(`${root}/home/feed`).query({ city_code: '310100' }).expect(200),
      api().get(`${root}/cities/hot`).expect(200),
    ]);
    expect(skill.body.data.items).toContainEqual(expect.objectContaining({ id }));
    expect(user.body.data.items).toContainEqual(expect.objectContaining({ id: owner.user_id }));
    expect(requests.body.data.items).toContainEqual(
      expect.objectContaining({ id: demand.id, is_anonymous: true }),
    );
    expect(
      requests.body.data.items.find((row: { id: string }) => row.id === demand.id).publisher_id,
    ).toBeUndefined();
    expect(feed.body.data.categories.length).toBeGreaterThanOrEqual(10);
    expect(feed.body.data.recommended_skills).toContainEqual(expect.objectContaining({ id }));
    expect(hot.body.data.every((city: { is_hot: boolean }) => city.is_hot)).toBe(true);

    await db
      .insertInto('blocks')
      .values({ blocker_id: owner.user_id, blocked_id: viewer.user_id })
      .execute();
    const blocked = await api()
      .get(`${root}/skills/${id}`)
      .set('Authorization', auth(viewer))
      .expect(403);
    expect(blocked.body.code).toBe(40302);
    const filtered = await api()
      .get(`${root}/search`)
      .set('Authorization', auth(viewer))
      .query({ q, type: 'skill' })
      .expect(200);
    expect(filtered.body.data.items.some((row: { id: string }) => row.id === id)).toBe(false);
    const dashboard = await api()
      .get(`${root}/me/expert/dashboard`)
      .set('Authorization', auth(owner))
      .expect(200);
    expect(dashboard.body.data).toMatchObject({
      pending_orders: 0,
      active_orders: 0,
      month_income: 0,
    });
  });

  it('documents the full public scope and omits dev review outside development', async () => {
    const swagger = await api().get('/api/docs-json').expect(200);
    const paths = swagger.body.paths;
    expect(paths[`${root}/me/skills/{id}`]).toMatchObject({
      put: expect.any(Object),
      delete: expect.any(Object),
    });
    expect(paths[`${root}/nearby/skills`].get).toBeDefined();
    expect(paths['/dev/skills/{id}/review']).toBeUndefined();
    await api().post('/dev/skills/1/review').send({ decision: 'pass' }).expect(404);
  });
});
