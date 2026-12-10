import { createHash, createHmac } from 'node:crypto';

export function signRequest(
  secret: string,
  method: string,
  target: string,
  timestamp: string,
  nonce: string,
  body: Buffer,
) {
  const digest = createHash('sha256').update(body).digest('hex');
  const message = [method, target, timestamp, nonce, digest].join('\n');
  return createHmac('sha256', Buffer.from(secret, 'hex')).update(message).digest();
}
