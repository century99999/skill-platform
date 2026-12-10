import { createHmac, timingSafeEqual } from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function decodeTotpSecret(secret: string): Buffer {
  // An unpadded, 32-character Base32 secret carries 160 bits.
  if (!/^[A-Z2-7]{32}$/.test(secret)) throw new Error('Invalid TOTP secret format');
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of secret) {
    buffer = (buffer << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(buffer >> bits);
      buffer &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

export function totpCode(key: Buffer, step: bigint): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(step);
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export function verifyTotp(secret: string, code: string, now: Date): bigint | undefined {
  const key = decodeTotpSecret(secret);
  const current = BigInt(Math.floor(now.getTime() / 30_000));
  const candidate = Buffer.from(code);
  for (const step of [current, current - 1n, current + 1n]) {
    if (step >= 0n && timingSafeEqual(candidate, Buffer.from(totpCode(key, step)))) return step;
  }
}
