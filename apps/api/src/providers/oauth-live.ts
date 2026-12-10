import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';
import { requiredEnv } from '../common/env';
import { ApiError } from '../common/http';
import type { OAuthProvider, OAuthProviderName } from './account.providers';

type OAuthSettings = { wechatAppId: string; wechatSecret: string; appleAudience: string[] };

function oauthSettings(): OAuthSettings {
  return {
    wechatAppId: requiredEnv('WECHAT_LOGIN_APP_ID'),
    wechatSecret: requiredEnv('WECHAT_LOGIN_APP_SECRET'),
    appleAudience: requiredEnv('APPLE_LOGIN_AUDIENCES')
      .split(',')
      .map((aud) => aud.trim())
      .filter(Boolean),
  };
}

type PublicKey = JsonWebKey & { kid?: string; alg?: string; use?: string };
const maxKeyAge = 60 * 60 * 1000;

export class LiveOAuthProvider implements OAuthProvider {
  private keys = new Map<string, KeyObject>();
  private expires = 0;
  private refreshedAt?: number;
  private pending?: Promise<void>;

  constructor(
    private readonly settings = oauthSettings(),
    private readonly transport: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async identify(provider: OAuthProviderName, proof: string, expectedNonce?: string) {
    try {
      return provider === 'wechat'
        ? await this.wechat(proof)
        : await this.apple(proof, expectedNonce);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(40101, '第三方登录凭证无效');
    }
  }

  private async wechat(code: string) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(code)) throw new Error('Invalid WeChat OAuth code');
    const url = new URL('https://api.weixin.qq.com/sns/oauth2/access_token');
    url.search = new URLSearchParams({
      appid: this.settings.wechatAppId,
      secret: this.settings.wechatSecret,
      code,
      grant_type: 'authorization_code',
    }).toString();
    const response = await this.request(url);
    const result = (await response.json()) as { errcode?: number; unionid?: string };
    if (
      (result?.errcode !== undefined && result.errcode !== 0) ||
      typeof result?.unionid !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(result.unionid)
    )
      throw new Error('Invalid WeChat unionid');
    return result.unionid;
  }

  private async apple(nonceCode: string, expectedNonce?: string) {
    if (!expectedNonce || !/^[a-f0-9]{64}$/.test(expectedNonce))
      throw new Error('Missing Apple nonce');
    const [encodedHeader, encodedPayload, signature, extra] = nonceCode.split('.');
    if (
      extra !== undefined ||
      ![encodedHeader, encodedPayload, signature].every((part) =>
        /^[A-Za-z0-9_-]+$/.test(part ?? ''),
      )
    )
      throw new Error('Invalid Apple identity JWT');
    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString()) as {
      alg?: string;
      kid?: string;
      crit?: unknown;
    };
    if (
      !header ||
      header.alg !== 'RS256' ||
      header.crit !== undefined ||
      typeof header.kid !== 'string' ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(header.kid)
    )
      throw new Error('Invalid Apple signing header');
    if (
      this.now() >= this.expires ||
      (!this.keys.has(header.kid) && this.now() - (this.refreshedAt ?? 0) > 60000)
    )
      await this.refreshKeys();
    const key = this.keys.get(header.kid);
    if (
      !key ||
      !verify(
        'RSA-SHA256',
        Buffer.from(`${encodedHeader}.${encodedPayload}`),
        key,
        Buffer.from(signature, 'base64url'),
      )
    )
      throw new Error('Invalid Apple JWT signature');

    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString()) as {
      aud?: string;
      iss?: string;
      sub?: string;
      iat?: number;
      exp?: number;
      nonce?: string;
    };
    const now = Math.floor(this.now() / 1000);
    if (
      !payload ||
      payload.iss !== 'https://appleid.apple.com' ||
      typeof payload.aud !== 'string' ||
      !this.settings.appleAudience.includes(payload.aud) ||
      typeof payload.sub !== 'string' ||
      !/^[A-Za-z0-9_.-]{1,255}$/.test(payload.sub) ||
      typeof payload.iat !== 'number' ||
      !Number.isSafeInteger(payload.iat) ||
      payload.iat > now + 60 ||
      typeof payload.exp !== 'number' ||
      !Number.isSafeInteger(payload.exp) ||
      payload.exp <= now ||
      payload.nonce !== expectedNonce
    )
      throw new Error('Invalid Apple JWT claims');
    return payload.sub;
  }

  private async request(url: URL) {
    let response: Response;
    try {
      response = await this.transport(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
      });
    } catch {
      throw new ApiError(50000, '第三方登录服务暂不可用');
    }
    if (!response.ok) throw new ApiError(50000, '第三方登录服务暂不可用');
    return response;
  }

  private refreshKeys() {
    this.pending ??= this.loadKeys().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async loadKeys() {
    const response = await this.request(new URL('https://appleid.apple.com/auth/keys'));
    const result = (await response.json()) as { keys?: PublicKey[] };
    const keys = new Map<string, KeyObject>();
    if (!Array.isArray(result.keys) || result.keys.length > 32)
      throw new Error('Invalid Apple public key set');
    for (const jwk of result.keys) {
      if (
        jwk.kty !== 'RSA' ||
        jwk.use !== 'sig' ||
        jwk.alg !== 'RS256' ||
        typeof jwk.kid !== 'string'
      )
        continue;
      const key = createPublicKey({ key: jwk, format: 'jwk' });
      if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
        throw new Error('Invalid Apple public key');
      if (keys.has(jwk.kid)) throw new Error('Duplicate Apple public key ID');
      keys.set(jwk.kid, key);
    }
    if (!keys.size) throw new Error('Invalid Apple public key set');
    this.keys = keys;
    this.refreshedAt = this.now();
    this.expires = this.refreshedAt + maxKeyAge;
  }
}
