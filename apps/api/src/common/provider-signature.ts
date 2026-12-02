import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from './http';

export function verifyMockSignature(env: string, raw: Buffer, signature: string) {
  const key = process.env[env];
  if (
    !key ||
    !/^[a-f0-9]{64}$/i.test(key) ||
    !/^[a-f0-9]{64}$/i.test(signature) ||
    !timingSafeEqual(
      createHmac('sha256', Buffer.from(key, 'hex')).update(raw).digest(),
      Buffer.from(signature, 'hex'),
    )
  ) {
    throw new ApiError(40101, '回调签名无效');
  }
}
