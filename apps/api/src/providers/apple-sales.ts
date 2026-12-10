import { createPrivateKey, sign } from 'node:crypto';
import { requiredEnv } from '../common/env';

export async function appleSalesReport(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid Apple report date');
  const issuer = requiredEnv('APPLE_REPORTS_ISSUER_ID');
  const keyId = requiredEnv('APPLE_REPORTS_KEY_ID');
  const privateKey = createPrivateKey(requiredEnv('APPLE_REPORTS_PRIVATE_KEY'));
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const t = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'ES256', kid: keyId, typ: 'JWT' });
  const claims = encode({ iss: issuer, aud: 'appstoreconnect-v1', iat: t, exp: t + 600 });
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  const url = new URL('https://api.appstoreconnect.apple.com/v1/salesReports');
  url.search = new URLSearchParams({
    'filter[frequency]': 'DAILY',
    'filter[reportDate]': date,
    'filter[reportSubType]': 'SUMMARY',
    'filter[reportType]': 'SALES',
    'filter[vendorNumber]': requiredEnv('APPLE_REPORTS_VENDOR_NUMBER'),
    'filter[version]': '1_0',
  }).toString();
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${header}.${claims}.${signature}`,
      Accept: 'application/a-gzip',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok || !response.body) throw new Error('Apple sales report unavailable');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 32 * 1024 * 1024) {
        await reader.cancel();
        throw new Error('Apple sales report exceeds size limit');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}
