import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ApiRequest } from '../src/common/http';

const load = createRequire(import.meta.url);
const { createApp } = load('../dist/app.js') as typeof import('../src/app');
const { rejectDevRoutes, validateProduction, rejectDevelopmentData } = load(
  '../dist/common/production.js',
) as typeof import('../src/common/production');
const { redactLog, writeProductionLog } = load(
  '../dist/common/production-log.js',
) as typeof import('../src/common/production-log');
const { RedisConnection } = load('../dist/common/redis.js') as typeof import('../src/common/redis');
const { TrafficLimiter } = load(
  '../dist/common/traffic.js',
) as typeof import('../src/common/traffic');

const { closeAfterRequests } = load(
  '../dist/common/shutdown.js',
) as typeof import('../src/common/shutdown');

const randomSecret = () => randomBytes(32).toString('hex');

function productionEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    DATABASE_URL: process.env.DATABASE_URL,
    REDIS_URL: process.env.REDIS_URL,
    JWT_ACCESS_SECRET: randomSecret(),
    FIELD_ENCRYPTION_KEY: randomSecret(),
    FIELD_HASH_KEY: randomSecret(),
    REQUEST_SIGNING_SECRET: randomSecret(),
    METRICS_TOKEN: randomSecret(),
    ADMIN_ORIGIN: 'https://admin.example.invalid',
    SMS_PROVIDER: 'tencent',
    OAUTH_PROVIDER: 'real',
    DEVICE_RISK_PROVIDER: 'tencent',
    STORAGE_PROVIDER: 'cloud',
    CONTENT_AUDIT_PROVIDER: 'tencent',
    FACE_VERIFY_PROVIDER: 'tencent',
    MAP_PROVIDER: 'tencent',
    IM_PROVIDER: 'tencent',
    PUSH_PROVIDER: 'real',
    PAYMENT_PROVIDER: 'real',
    WECHAT_PAY_APP_ID: 'wx1234567890abcdef',
    WECHAT_PAY_MERCHANT_ID: '1900000001',
    WECHAT_PAY_MERCHANT_SERIAL: 'AA11BB22CC33',
    WECHAT_PAY_PRIVATE_KEY: 'fixture-merchant-key',
    WECHAT_PAY_PLATFORM_KEYS: 'fixture-platform-key-set',
    WECHAT_PAY_API_V3_KEY: randomBytes(16).toString('hex'),
    WECHAT_PAY_NOTIFY_URL: 'https://api.example.invalid/api/v1/payments/wechat/notify',
    ALIPAY_APP_ID: '2014072300007148',
    ALIPAY_SELLER_ID: '2088111111111111',
    ALIPAY_PRIVATE_KEY: 'fixture-merchant-key',
    ALIPAY_PLATFORM_PUBLIC_KEY: 'fixture-platform-key',
    ALIPAY_NOTIFY_URL: 'https://api.example.invalid/api/v1/payments/alipay/notify',
    ALIPAY_ENVIRONMENT: 'sandbox',
    ALIPAY_MAX_SPLIT_BPS: '10000',
    WECHAT_PAY_MAX_SPLIT_BPS: '10000',
    APPLE_IAP_PROVIDER: 'apple',
    APPLE_IAP_ENVIRONMENT: 'sandbox',
    APPLE_IAP_BUNDLE_ID: 'com.example.app',
    APPLE_IAP_ROOT_CERTIFICATES: 'fixture-roots',
    APPLE_IAP_API_KEY_ID: 'fixture-key-id',
    APPLE_IAP_ISSUER_ID: 'fixture-issuer',
    APPLE_IAP_API_PRIVATE_KEY: 'fixture-private-key',
    WECHAT_LOGIN_APP_ID: 'wx1234567890abcdef',
    WECHAT_LOGIN_APP_SECRET: 'fixture-oauth-secret',
    APPLE_LOGIN_AUDIENCES: 'com.example.app',
    TENCENT_CAPTCHA_APP_ID: '1000000000',
    TENCENT_CAPTCHA_APP_SECRET: 'fixture-captcha-secret',
    TENCENT_CLOUD_SECRET_ID: 'fixture-id',
    TENCENT_CLOUD_SECRET_KEY: randomSecret(),
    COS_REGION: 'ap-beijing',
    COS_PUBLIC_BUCKET: 'sample-public-1250000000',
    COS_PRIVATE_BUCKET: 'sample-private-1250000000',
    TENCENT_SMS_REGION: 'ap-guangzhou',
    TENCENT_SMS_SDK_APP_ID: '1',
    TENCENT_SMS_SIGN_NAME: 'fixture-sign',
    TENCENT_SMS_TEMPLATE_ID: '1',
    TENCENT_MODERATION_REGION: 'ap-guangzhou',
    TENCENT_FACE_RULE_ID: '5',
    TENCENT_FACE_REDIRECT_URL: 'https://api.example.invalid/api/v1/identity/face/redirect',
    FACE_CALLBACK_SECRET: randomSecret(),
    TENCENT_MAP_API_KEY: randomSecret(),
    TENCENT_IM_SDK_APP_ID: '1400000000',
    TENCENT_IM_SIGNING_KEY: randomSecret(),
    TENCENT_IM_CALLBACK_TOKEN: randomSecret(),
    JPUSH_APP_KEY: 'fixture-app',
    JPUSH_MASTER_SECRET: randomSecret(),
    JPUSH_APNS_PRODUCTION: 'false',
    JPUSH_SUPPORT_ALIASES: 'fixture-ops',
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('M10.2 production boot and logs', () => {
  it('rejects the process before listening and logs only configuration names', () => {
    const invalid = {
      ...productionEnv(),
      SMS_PROVIDER: 'mock',
      JWT_ACCESS_SECRET: 'private-fixture',
    };
    const child = spawnSync(process.execPath, ['dist/main.js'], {
      env: { ...process.env, ...invalid, SENTRY_DSN: '' },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(child.status).toBe(1);
    const message: unknown = JSON.parse(child.stderr.trim());
    expect(message).toMatchObject({
      level: 'error',
      context: 'Bootstrap',
      message: expect.stringContaining('SMS_PROVIDER cannot use mock'),
    });
    expect(child.stderr).toContain('JWT_ACCESS_SECRET');
    expect(child.stderr).not.toContain('private-fixture');
    expect(child.stdout).not.toContain('Listening');
  });

  it('rejects absent configuration, a malformed origin and any additional mock provider', () => {
    const env = productionEnv();
    expect(() => validateProduction(env)).not.toThrow();
    expect(() =>
      validateProduction({
        ...env,
        ADMIN_ORIGIN: 'http://admin.example.invalid',
        REDIS_URL: '',
        EXTRA_PROVIDER: 'mock',
      }),
    ).toThrow(/EXTRA_PROVIDER.*REDIS_URL.*ADMIN_ORIGIN/);
  });

  it('checks that no development controller is registered even after configuration passes', () => {
    vi.stubEnv('NODE_ENV', 'production');
    class Regular {
      ready() {}
    }
    class Development {
      simulate() {}
    }
    Reflect.defineMetadata(PATH_METADATA, ['health'], Regular);
    Reflect.defineMetadata(PATH_METADATA, 'ready', Regular.prototype.ready);
    Reflect.defineMetadata(PATH_METADATA, '', Development);
    Reflect.defineMetadata(PATH_METADATA, ['/dev/simulate'], Development.prototype.simulate);
    const modules = new ModulesContainer();
    modules.set('test', { controllers: new Map([['health', { metatype: Regular }]]) } as never);
    expect(() => rejectDevRoutes(modules)).not.toThrow();
    modules.set('invalid', { controllers: new Map([['dev', { metatype: Development }]]) } as never);
    expect(() => rejectDevRoutes(modules)).toThrow('/dev route');
  });

  it('stops accepting connections and drains an active request before closing resources', async () => {
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    let responseReady!: () => void;
    const finish = new Promise<void>((resolve) => {
      responseReady = resolve;
    });
    const server = createServer((_req, res) => {
      requestStarted();
      void finish.then(() => res.end('drained'));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const ongoing = fetch(url);
    await started;
    const close = vi.fn(async () => {});
    const closing = closeAfterRequests(server, close);
    try {
      expect(server.listening).toBe(false);
      expect(close).not.toHaveBeenCalled();
      await expect(fetch(url)).rejects.toThrow();
    } finally {
      responseReady();
      await closing;
    }
    expect(await (await ongoing).text()).toBe('drained');
    expect(close).toHaveBeenCalledOnce();
  });

  it('redacts document number, phone, bank account and authentication secrets', () => {
    const secrets = ['99000019960101001X', '19900000123', '6214 0000 9999 4321', 'synthetic-token'];
    const input = `id_card=${secrets[0]} phone=${secrets[1]} paid from ${secrets[2]}, Authorization: Bearer ${secrets[3]}`;
    for (const secret of secrets) expect(redactLog(input)).not.toContain(secret);
    expect(redactLog(input)).toContain('paid from');
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      writeProductionLog('info', input, { request_id: 'fixture-request', user_id: '42' });
      const line = String(output.mock.calls[0][0]);
      expect(JSON.parse(line)).toMatchObject({ request_id: 'fixture-request', user_id: '42' });
      for (const secret of secrets) expect(line).not.toContain(secret);
    } finally {
      output.mockRestore();
    }
  });
});

describe('M10.2 HTTP guards and observability', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp();
    await app.init();
  });
  afterAll(() => app?.close());

  it('rejects demo configuration and the seeded database in production', async () => {
    for (const item of [
      { MOCK_MODE: 'true' },
      { DEMO_ACCOUNTS: '1' },
      { PROFILE: 'asset://demo-avatar/4' },
      { APP_USER: '19900000001' },
    ]) {
      expect(() => validateProduction({ ...productionEnv(), ...item })).toThrow(
        'development configuration',
      );
    }
    const { Database } = load(
      '../dist/common/database.js',
    ) as typeof import('../src/common/database');
    await expect(rejectDevelopmentData(app.get(Database))).rejects.toThrow('development accounts');
    await request(app.getHttpServer())
      .get('/dev/portraits/0')
      .set('X-Mobile-Mode', 'mock-debug')
      .expect(404);
  });

  it('reports liveness when readiness loses Redis', async () => {
    const redis = vi
      .spyOn(app.get(RedisConnection), 'ping')
      .mockRejectedValue(new Error('offline'));
    try {
      await request(app.getHttpServer()).get('/health/live').expect(200);
      await request(app.getHttpServer()).get('/health/ready').expect(503);
    } finally {
      redis.mockRestore();
    }
    await request(app.getHttpServer()).get('/health/ready').expect(200);
  });

  it('serves Helmet headers, restricts browser origins and rejects oversized JSON', async () => {
    vi.stubEnv('ADMIN_ORIGIN', 'https://admin.example.invalid');
    const http = request(app.getHttpServer());
    const valid = await http
      .get('/health/live')
      .set('Origin', 'https://admin.example.invalid')
      .expect(200);
    expect(valid.headers['x-content-type-options']).toBe('nosniff');
    expect(valid.headers['access-control-allow-origin']).toBe('https://admin.example.invalid');
    const foreign = await http
      .get('/health/live')
      .set('Origin', 'https://other.example.invalid')
      .expect(200);
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
    const oversized = await http
      .post('/api/v1/auth/login/sms')
      .send({ code: '0'.repeat(1024 * 1024) })
      .expect(413);
    expect(oversized.body.code).toBe(40001);
  });

  it('counts rejected payment callbacks and requires internal access and a metrics token', async () => {
    const token = randomSecret();
    vi.stubEnv('METRICS_TOKEN', token);
    const http = request(app.getHttpServer());
    await http.get('/metrics').expect(404);
    await http.post('/api/v1/payments/notify/wechat').send({}).expect(400);
    const authorized = await http
      .get('/metrics')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(authorized.text).toContain('skill_payment_callback_failures_total{channel="wechat"} 1');
    expect(authorized.text).toContain('skill_http_request_duration_seconds_bucket');
    expect(authorized.text).toContain('skill_queue_backlog_jobs{queue="order-maintenance"}');
  });

  it('shares strict IP counters through Redis and isolates authenticated user limits', async () => {
    vi.stubEnv('API_RATE_LIMIT_ENABLED', 'true');
    const limiter = app.get(TrafficLimiter);
    const peer = { path: '/api/v1/auth/login/sms', method: 'POST', ip: randomUUID() } as ApiRequest;
    for (let i = 0; i < 20; i++) await limiter.check(peer);
    await expect(limiter.check(peer)).rejects.toMatchObject({ code: 42901 });
    const withdraw = { ...peer, path: '/api/v1/me/withdrawals' } as ApiRequest;
    const user = randomUUID();
    for (let i = 0; i < 6; i++) await limiter.check(withdraw, user);
    await expect(limiter.check(withdraw, user)).rejects.toMatchObject({ code: 42901 });
    await expect(limiter.check(withdraw, randomUUID())).resolves.toBeUndefined();
  });
});
