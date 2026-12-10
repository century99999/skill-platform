import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  RawBodyRequest,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { requiredEnv } from './env';
import { ApiError, ApiRequest } from './http';
import { RedisConnection } from './redis';
import { AccountProviders } from '../providers/account.providers';

const skewSeconds = 300;
const providerCallback = Symbol('providerCallback');
export const ProviderCallback = () => SetMetadata(providerCallback, true);

@Injectable()
export class RequestSignatureGuard implements CanActivate {
  private readonly secret?: string;

  constructor(
    private readonly redis: RedisConnection,
    private readonly reflector: Reflector,
  ) {
    const production = process.env.NODE_ENV === 'production';
    const mode = process.env.REQUEST_SIGNING_MODE ?? (production ? 'required' : 'disabled');
    if (mode === 'required') {
      const key = requiredEnv('REQUEST_SIGNING_SECRET');
      if (/^[0-9a-f]{64}$/i.test(key)) this.secret = key;
      else throw new Error('REQUEST_SIGNING_SECRET must contain 32 hexadecimal bytes');
    } else if (mode !== 'disabled' || production) {
      throw new Error('Invalid request signing mode');
    }
  }

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<RawBodyRequest<ApiRequest>>();
    if (
      !this.secret ||
      !req.path.startsWith('/api/v1/') ||
      this.reflector.get<boolean>(providerCallback, context.getHandler())
    )
      return true;

    const timestamp = req.get('x-timestamp') ?? '';
    const nonce = req.get('x-nonce') ?? '';
    const supplied = req.get('x-sign') ?? '';
    if (
      !/^[0-9]{10}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > skewSeconds ||
      !/^[A-Za-z0-9_-]{16,96}$/.test(nonce) ||
      !/^[0-9a-f]{64}$/i.test(supplied)
    ) {
      throw new ApiError(40101, '请求签名无效');
    }

    const body = createHash('sha256')
      .update(req.rawBody ?? Buffer.alloc(0))
      .digest('hex');
    const message = [req.method, req.originalUrl, timestamp, nonce, body].join('\n');
    const expected = createHmac('sha256', Buffer.from(this.secret, 'hex')).update(message).digest();
    if (!timingSafeEqual(expected, Buffer.from(supplied, 'hex'))) {
      throw new ApiError(40101, '请求签名无效');
    }
    const recorded = await this.redis.set(
      `auth:request-nonce:${nonce}`,
      '1',
      'EX',
      skewSeconds * 2 + 1,
      'NX',
    );
    if (recorded !== 'OK') throw new ApiError(40101, '请求签名已使用');
    return true;
  }
}

@Injectable()
export class DeviceRiskGuard implements CanActivate {
  constructor(private readonly providers: AccountProviders) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    await this.providers.deviceRisk.verify(
      req.get('x-device-risk-token'),
      req.ip ?? req.socket.remoteAddress ?? '',
    );
    return true;
  }
}
