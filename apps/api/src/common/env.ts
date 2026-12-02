import { resolve } from 'node:path';
import { config } from 'dotenv';

config({ path: resolve(__dirname, '../../../../.env'), quiet: true });

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }
  return value;
}

export function secret(name: string): Buffer {
  const value = requiredEnv(name);
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw new Error(`${name} must contain 32 bytes encoded as hexadecimal`);
  }
  if (
    process.env.NODE_ENV === 'production' &&
    /^(?:0123456789abcdef){4}$|^(?:abcdef0123456789){4}$/i.test(value)
  ) {
    throw new Error(`Replace the development sample for ${name}`);
  }
  return Buffer.from(value, 'hex');
}

export function jwtAccessSecret(): string {
  const value = requiredEnv('JWT_ACCESS_SECRET');
  if (Buffer.byteLength(value) < 32) {
    throw new Error('JWT_ACCESS_SECRET must contain at least 32 bytes');
  }
  if (process.env.NODE_ENV === 'production' && value === 'local-development-jwt-secret-only') {
    throw new Error('Replace the development sample for JWT_ACCESS_SECRET');
  }
  return value;
}
