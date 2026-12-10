import { createHash, createHmac } from 'node:crypto';
import { requiredEnv } from '../common/env';

export type TencentCredentials = { id: string; key: string };

export function tencentCredentials(): TencentCredentials {
  return {
    id: requiredEnv('TENCENT_CLOUD_SECRET_ID'),
    key: requiredEnv('TENCENT_CLOUD_SECRET_KEY'),
  };
}

export class TencentApiError extends Error {
  constructor(readonly code: string) {
    super('Tencent Cloud API request failed');
  }
}

type CloudRequest = {
  service: string;
  action: string;
  version: string;
  region?: string;
  body: object;
};

const algorithm = 'TC3-HMAC-SHA256';
const contentType = 'application/json; charset=utf-8';
const signedHeaders = 'content-type;host;x-tc-action';

const hmac = (key: string | Buffer, data: string) =>
  createHmac('sha256', key).update(data).digest();
const hash = (data: string) => createHash('sha256').update(data).digest('hex');

export class TencentApi {
  constructor(
    private readonly credentials: TencentCredentials = tencentCredentials(),
    private readonly transport: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async call<T extends object>(request: CloudRequest): Promise<T> {
    const { service, action, version, region } = request;
    const host = `${service}.tencentcloudapi.com`;
    const timestamp = Math.floor(this.now() / 1000);
    const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
    const body = JSON.stringify(request.body);
    const canonical = [
      'POST',
      '/',
      '',
      `content-type:${contentType}`,
      `host:${host}`,
      `x-tc-action:${action.toLowerCase()}`,
      '',
      signedHeaders,
      hash(body),
    ].join('\n');
    const scope = `${date}/${service}/tc3_request`;
    const signingKey = hmac(hmac(hmac(`TC3${this.credentials.key}`, date), service), 'tc3_request');
    const signature = hmac(
      signingKey,
      [algorithm, timestamp, scope, hash(canonical)].join('\n'),
    ).toString('hex');
    const headers = {
      Authorization: `${algorithm} Credential=${this.credentials.id}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      'Content-Type': contentType,
      'X-TC-Action': action,
      'X-TC-Timestamp': String(timestamp),
      'X-TC-Version': version,
      ...(region ? { 'X-TC-Region': region } : {}),
    };

    const response = await this.transport(`https://${host}/`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
      headers,
      body,
    });
    if (!response.ok) throw new TencentApiError('UnexpectedHttpStatus');
    const envelope = (await response.json()) as { Response?: T & { Error?: { Code?: unknown } } };
    const result = envelope?.Response;
    if (result?.Error) {
      const { Code } = result.Error;
      throw new TencentApiError(
        typeof Code === 'string' && /^[a-z0-9.]{1,100}$/i.test(Code) ? Code : 'UnknownError',
      );
    }
    if (!result || typeof result !== 'object' || Array.isArray(result))
      throw new TencentApiError('InvalidResponse');
    return result;
  }
}
