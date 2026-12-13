import type { Database } from './database';
import { PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';

const providerModes: Record<string, readonly string[]> = {
  SMS_PROVIDER: ['tencent'],
  OAUTH_PROVIDER: ['real'],
  DEVICE_RISK_PROVIDER: ['tencent'],
  STORAGE_PROVIDER: ['cloud'],
  CONTENT_AUDIT_PROVIDER: ['tencent'],
  FACE_VERIFY_PROVIDER: ['tencent'],
  MAP_PROVIDER: ['tencent'],
  IM_PROVIDER: ['real', 'tencent'],
  PUSH_PROVIDER: ['real'],
  PAYMENT_PROVIDER: ['real'],
  APPLE_IAP_PROVIDER: ['real', 'apple'],
};

const providerConfiguration: Record<string, readonly string[]> = {
  STORAGE_PROVIDER: [
    'TENCENT_CLOUD_SECRET_ID',
    'TENCENT_CLOUD_SECRET_KEY',
    'COS_REGION',
    'COS_PUBLIC_BUCKET',
    'COS_PRIVATE_BUCKET',
  ],
  SMS_PROVIDER: [
    'TENCENT_CLOUD_SECRET_ID',
    'TENCENT_CLOUD_SECRET_KEY',
    'TENCENT_SMS_REGION',
    'TENCENT_SMS_SDK_APP_ID',
    'TENCENT_SMS_SIGN_NAME',
    'TENCENT_SMS_TEMPLATE_ID',
  ],
  CONTENT_AUDIT_PROVIDER: [
    'TENCENT_CLOUD_SECRET_ID',
    'TENCENT_CLOUD_SECRET_KEY',
    'TENCENT_MODERATION_REGION',
  ],
  MAP_PROVIDER: ['TENCENT_MAP_API_KEY'],
  OAUTH_PROVIDER: ['WECHAT_LOGIN_APP_ID', 'WECHAT_LOGIN_APP_SECRET', 'APPLE_LOGIN_AUDIENCES'],
  DEVICE_RISK_PROVIDER: [
    'TENCENT_CLOUD_SECRET_ID',
    'TENCENT_CLOUD_SECRET_KEY',
    'TENCENT_CAPTCHA_APP_ID',
    'TENCENT_CAPTCHA_APP_SECRET',
  ],
  APPLE_IAP_PROVIDER: [
    'APPLE_IAP_ENVIRONMENT',
    'APPLE_IAP_BUNDLE_ID',
    'APPLE_IAP_ROOT_CERTIFICATES',
    'APPLE_IAP_API_KEY_ID',
    'APPLE_IAP_ISSUER_ID',
    'APPLE_IAP_API_PRIVATE_KEY',
  ],
  PAYMENT_PROVIDER: [
    'WECHAT_PAY_APP_ID',
    'WECHAT_PAY_MERCHANT_ID',
    'WECHAT_PAY_MERCHANT_SERIAL',
    'WECHAT_PAY_PRIVATE_KEY',
    'WECHAT_PAY_PLATFORM_KEYS',
    'WECHAT_PAY_API_V3_KEY',
    'WECHAT_PAY_NOTIFY_URL',
    'WECHAT_PAY_MAX_SPLIT_BPS',
    'ALIPAY_APP_ID',
    'ALIPAY_SELLER_ID',
    'ALIPAY_PRIVATE_KEY',
    'ALIPAY_PLATFORM_PUBLIC_KEY',
    'ALIPAY_NOTIFY_URL',
    'ALIPAY_ENVIRONMENT',
    'ALIPAY_MAX_SPLIT_BPS',
  ],
  IM_PROVIDER: ['TENCENT_IM_SDK_APP_ID', 'TENCENT_IM_SIGNING_KEY', 'TENCENT_IM_CALLBACK_TOKEN'],
  PUSH_PROVIDER: [
    'JPUSH_APP_KEY',
    'JPUSH_MASTER_SECRET',
    'JPUSH_APNS_PRODUCTION',
    'JPUSH_SUPPORT_ALIASES',
  ],
};

export class StartupConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Production startup rejected: ${issues.join(', ')}`);
  }
}

function urlUses(value: string | undefined, protocols: string[]): URL | undefined {
  try {
    const url = new URL(value ?? '');
    return url.hostname && protocols.includes(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

export function validateProduction(env = process.env) {
  if (env.NODE_ENV !== 'production') return;
  const issues = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (
      (/^(MOCK_MODE|M8_SMOKE|DEMO_MODE|DEMO_ACCOUNTS?|DEMO_PROFILES|SEED_DEMO)$/i.test(key) &&
        value &&
        !/^(0|false)$/i.test(value.trim())) ||
      value?.includes('asset://demo-avatar/') ||
      /(?:^|\D)1990000000[1-6](?:$|\D)/.test(value ?? '')
    )
      issues.add(`${key} contains development configuration`);
    if (/_PROVIDER$/.test(key) && value?.trim().toLowerCase() === 'mock') {
      issues.add(`${key} cannot use mock`);
    }
  }
  for (const [key, modes] of Object.entries(providerModes)) {
    if (!env[key]) issues.add(`${key} is required`);
    else if (!modes.includes(env[key]) && !issues.has(`${key} cannot use mock`)) {
      issues.add(`${key} has an unsupported mode`);
    }
  }

  for (const [mode, names] of Object.entries(providerConfiguration)) {
    if (!providerModes[mode].includes(env[mode] ?? '')) continue;
    for (const name of names) {
      if (!env[name]?.trim()) issues.add(`${name} is required`);
    }
  }
  if (providerModes.APPLE_IAP_PROVIDER.includes(env.APPLE_IAP_PROVIDER ?? '')) {
    if (!['sandbox', 'production'].includes(env.APPLE_IAP_ENVIRONMENT ?? ''))
      issues.add('APPLE_IAP_ENVIRONMENT must be sandbox or production');
    if (env.APPLE_IAP_ENVIRONMENT === 'production') {
      for (const name of [
        'APPLE_IAP_APPLE_ID',
        'APPLE_REPORTS_ISSUER_ID',
        'APPLE_REPORTS_KEY_ID',
        'APPLE_REPORTS_PRIVATE_KEY',
        'APPLE_REPORTS_VENDOR_NUMBER',
      ]) {
        if (!env[name]?.trim()) issues.add(`${name} is required`);
      }
    }
  }
  if (env.PAYMENT_PROVIDER === 'real') {
    for (const key of ['WECHAT_PAY_MAX_SPLIT_BPS', 'ALIPAY_MAX_SPLIT_BPS']) {
      const value = env[key] ?? '';
      if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 10000)
        issues.add(`${key} must be a value from 1 to 10000 basis points`);
    }
    if (Buffer.byteLength(env.WECHAT_PAY_API_V3_KEY ?? '') !== 32)
      issues.add('WECHAT_PAY_API_V3_KEY must contain 32 bytes');
    if (!['sandbox', 'production'].includes(env.ALIPAY_ENVIRONMENT ?? ''))
      issues.add('ALIPAY_ENVIRONMENT must be sandbox or production');
    for (const [key, channel] of [
      ['WECHAT_PAY_NOTIFY_URL', 'wechat'],
      ['ALIPAY_NOTIFY_URL', 'alipay'],
    ]) {
      const url = urlUses(env[key], ['https:']);
      if (
        !url ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !url.pathname.endsWith(`/payments/${channel}/notify`)
      )
        issues.add(`${key} must be an HTTPS channel callback URL`);
    }
  }
  if (env.FACE_VERIFY_PROVIDER === 'tencent') {
    const callback = urlUses(env.TENCENT_FACE_REDIRECT_URL, ['https:']);
    if (
      !callback ||
      callback.username ||
      callback.password ||
      callback.search ||
      callback.hash ||
      !callback.pathname.endsWith('/identity/face/redirect')
    )
      issues.add('TENCENT_FACE_REDIRECT_URL must be an HTTPS face callback URL');
    if (!env.TENCENT_FACE_RULE_ID?.trim()) issues.add('TENCENT_FACE_RULE_ID is required');
    if (!/^[0-9a-f]{64}$/i.test(env.FACE_CALLBACK_SECRET ?? ''))
      issues.add('FACE_CALLBACK_SECRET requires a 32-byte hexadecimal secret');
  }

  if (!urlUses(env.DATABASE_URL, ['postgres:', 'postgresql:']))
    issues.add('DATABASE_URL is invalid or missing');
  if (!urlUses(env.REDIS_URL, ['redis:', 'rediss:'])) issues.add('REDIS_URL is invalid or missing');
  const origin = urlUses(env.ADMIN_ORIGIN, ['https:']);
  if (!origin || origin.origin !== env.ADMIN_ORIGIN)
    issues.add('ADMIN_ORIGIN must be an HTTPS origin');
  if (!/^[0-2]$/.test(env.TRUST_PROXY_HOPS ?? '0'))
    issues.add('TRUST_PROXY_HOPS must be 0, 1, or 2');
  if (env.REQUEST_SIGNING_MODE && env.REQUEST_SIGNING_MODE !== 'required') {
    issues.add('REQUEST_SIGNING_MODE must be required');
  }
  if (env.SENTRY_DSN && !urlUses(env.SENTRY_DSN, ['https:']))
    issues.add('SENTRY_DSN must use HTTPS');

  for (const key of ['JWT_ACCESS_SECRET', 'METRICS_TOKEN']) {
    const value = env[key] ?? '';
    if (Buffer.byteLength(value) < 32 || value === 'local-development-jwt-secret-only') {
      issues.add(`${key} requires at least 32 bytes of dedicated secret material`);
    }
  }
  const hexKeys = ['FIELD_ENCRYPTION_KEY', 'FIELD_HASH_KEY', 'REQUEST_SIGNING_SECRET'];
  for (const key of hexKeys) {
    const value = env[key] ?? '';
    if (
      !/^[0-9a-f]{64}$/i.test(value) ||
      /^(?:0123456789abcdef){4}$|^(?:abcdef0123456789){4}$/i.test(value)
    ) {
      issues.add(`${key} requires a 32-byte hexadecimal secret`);
    }
  }
  if (
    hexKeys.every((key) => env[key]) &&
    new Set(hexKeys.map((key) => env[key]!.toLowerCase())).size !== hexKeys.length
  ) {
    issues.add('Field and request-signing secrets must be distinct');
  }
  if (issues.size) throw new StartupConfigError([...issues]);
}

export async function rejectDevelopmentData(db: Database) {
  const marker = await db
    .selectFrom('development_accounts')
    .select('user_id')
    .limit(1)
    .executeTakeFirst();
  if (
    marker ||
    (await db
      .selectFrom('users')
      .select('id')
      .where('avatar_url', 'like', 'asset://demo-avatar/%')
      .limit(1)
      .executeTakeFirst())
  )
    throw new StartupConfigError(['development accounts in database']);
}

function paths(target: object) {
  const value: unknown = Reflect.getMetadata(PATH_METADATA, target);
  return typeof value === 'string' ? [value] : Array.isArray(value) ? (value as string[]) : [''];
}

export function rejectDevRoutes(modules: ModulesContainer) {
  if (process.env.NODE_ENV !== 'production') return;
  for (const module of modules.values()) {
    for (const { metatype } of module.controllers.values()) {
      if (!metatype?.prototype) continue;
      const handlers = Object.values(Object.getOwnPropertyDescriptors(metatype.prototype))
        .map((property) => property.value as unknown)
        .filter(
          (value): value is (...args: never[]) => unknown =>
            typeof value === 'function' && Reflect.hasMetadata(PATH_METADATA, value),
        );
      for (const root of paths(metatype)) {
        for (const handler of handlers) {
          if (paths(handler).some((path) => /(?:^|\/)dev(?:\/|$)/.test(`${root}/${path}`))) {
            throw new StartupConfigError(['a /dev route is registered']);
          }
        }
      }
    }
  }
}
