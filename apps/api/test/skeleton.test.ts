import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { sql } from 'kysely';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
const load = createRequire(import.meta.url);
const { createApp } = load('../dist/app.js') as typeof import('../src/app');
const { Database } = load('../dist/common/database.js') as typeof import('../src/common/database');
const { JwtAuthGuard } = load('../dist/common/auth.js') as typeof import('../src/common/auth');

describe('M0 API skeleton', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('reports healthy database and Redis with a correlated request id', async () => {
    const response = await request(app.getHttpServer()).get('/health').expect(200);
    expect(response.body).toEqual({
      code: 0,
      message: 'ok',
      data: { status: 'ok', postgres: 'ok', redis: 'ok' },
      request_id: response.headers['x-request-id'],
    });
    expect(response.body.request_id).toMatch(/^[a-f0-9-]{36}$/);
  });

  it('runs against PostgreSQL 16 with PostGIS and a recorded schema migration', async () => {
    const database = app.get(Database);
    const result = await sql<{ version: string; postgis: string; original: boolean }>`
      select current_setting('server_version_num') as version,
             postgis_lib_version() as postgis,
             exists (select 1 from schema_migrations where version = '0001_init.sql') as original
    `.execute(database);
    const row = result.rows[0];
    expect(row).toMatchObject({ version: expect.stringMatching(/^16[0-9]{4}$/), original: true });
    expect(row.postgis).toMatch(/^3[.]/);
  });

  it('publishes Swagger UI and the health route in OpenAPI', async () => {
    await request(app.getHttpServer()).get('/api/docs').expect(200);
    const document = await request(app.getHttpServer()).get('/api/docs-json').expect(200);
    expect(document.body.paths['/health'].get).toBeDefined();
    expect(document.body.components.securitySchemes.bearer.scheme).toBe('bearer');
  });

  it('normalizes HTTP errors', async () => {
    const response = await request(app.getHttpServer()).get('/not-a-route').expect(404);
    expect(response.body).toMatchObject({
      code: 40001,
      data: null,
      request_id: response.headers['x-request-id'],
    });
  });

  it('accepts a signed app token and rejects unrecognized and missing credentials', async () => {
    const jwt = app.get(JwtService);
    const guard = app.get(JwtAuthGuard);
    const db = app.get(Database);
    const user = await db
      .selectFrom('users')
      .select('id')
      .where('nickname', '=', '开发测试用户')
      .executeTakeFirstOrThrow();
    const session = await db
      .insertInto('refresh_tokens')
      .values({
        user_id: user.id,
        token_hash: crypto.randomUUID(),
        expires_at: new Date(Date.now() + 60000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    try {
      const payload = { sub: user.id, sid: session.id, role: 'user' };
      const token = await jwt.signAsync(payload);
      const req = { headers: { authorization: `Bearer ${token}` }, actor: undefined };
      await expect(guard.canActivate(new ExecutionContextHost([req]))).resolves.toBe(true);
      expect(req.actor).toMatchObject(payload);
      for (const authorization of ['Bearer invalid', undefined]) {
        const context = new ExecutionContextHost([{ headers: { authorization } }]);
        await expect(guard.canActivate(context)).rejects.toMatchObject({ code: 40101 });
      }
    } finally {
      await db.deleteFrom('refresh_tokens').where('id', '=', session.id).execute();
    }
  });

  it('has all required development seed rows and a verified expert', async () => {
    const db = app.get(Database);
    const [categories, cities, defaults, users, identity] = await Promise.all([
      db.selectFrom('skill_categories').selectAll().execute(),
      db.selectFrom('cities').selectAll().execute(),
      db.selectFrom('app_configs').select('key').execute(),
      db.selectFrom('users').select(['id', 'role', 'is_expert', 'nickname', 'phone_enc']).execute(),
      db.selectFrom('identity_verifications').select(['user_id', 'status']).execute(),
    ]);
    expect(categories.length).toBeGreaterThanOrEqual(10);
    expect(categories.some((row) => !row.allow_onsite)).toBe(true);
    expect(cities.length).toBeGreaterThanOrEqual(5);
    expect(defaults.map((row) => row.key)).toEqual(
      expect.arrayContaining([
        'platform_fee_rate',
        'min_withdraw',
        'withdraw_fee_rate',
        'order_auto_confirm_hours',
        'demand_expire_hours',
        'trip_fee_per_km',
      ]),
    );
    expect(users.find((row) => row.nickname === '开发测试用户')).toMatchObject({
      role: 'user',
      is_expert: false,
    });
    expect(users.find((row) => row.nickname === '开发测试管理员')).toMatchObject({ role: 'admin' });
    const expert = users.find((row) => row.nickname === '开发测试达人');
    expect(expert).toMatchObject({
      role: 'user',
      is_expert: true,
      phone_enc: expect.stringMatching(/^v1\./),
    });
    expect(identity).toContainEqual({ user_id: expert?.id, status: 'passed' });
  });
});
