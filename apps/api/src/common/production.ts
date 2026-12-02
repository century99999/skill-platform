import { PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';

const providerModes: Record<string, readonly string[]> = {
  SMS_PROVIDER: ['tencent'],
  OAUTH_PROVIDER: ['real'],
  DEVICE_RISK_PROVIDER: ['tencent'],
  STORAGE_PROVIDER: ['cloud'],
  CONTENT_AUDIT_PROVIDER: ['tencent'],
  FACE_VERIFY_PROVIDER: ['tencent', 'aliyun'],
  MAP_PROVIDER: ['tencent', 'amap'],
  IM_PROVIDER: ['real', 'tencent', 'netease'],
  PUSH_PROVIDER: ['real'],
  PAYMENT_PROVIDER: ['real'],
  APPLE_IAP_PROVIDER: ['real', 'apple'],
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
