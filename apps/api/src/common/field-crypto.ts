import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { secret } from './env';

export function encryptField(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret('FIELD_ENCRYPTION_KEY'), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

export function decryptField(value: string): string {
  const [version, iv, tag, content] = value.split('.');
  if (version !== 'v1' || !iv || !tag || content === undefined) {
    throw new Error('Invalid encrypted field');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    secret('FIELD_ENCRYPTION_KEY'),
    Buffer.from(iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(content, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

export function hashField(scope: string, value: string): string {
  return createHmac('sha256', secret('FIELD_HASH_KEY'))
    .update(scope)
    .update('\0')
    .update(value)
    .digest('hex');
}

export function hashPassword(value: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(value, salt, 64);
  return ['scrypt', salt.toString('hex'), hash.toString('hex')].join(':');
}

export async function derivePassword(value: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await deriveKey(value, salt);
  return ['scrypt', salt.toString('hex'), hash.toString('hex')].join(':');
}

export async function checkPassword(value: string, record: string): Promise<boolean> {
  const [type, salt, hash] = record.split(':');
  if (type !== 'scrypt' || !/^[0-9a-f]{32}$/.test(salt) || !/^[0-9a-f]{128}$/.test(hash)) {
    return false;
  }
  const candidate = await deriveKey(value, Buffer.from(salt, 'hex'));
  return timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

function deriveKey(value: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(value, salt, 64, (error, hash) => {
      if (error) reject(error);
      else resolve(hash);
    });
  });
}
