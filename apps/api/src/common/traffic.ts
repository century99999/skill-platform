import { CanActivate, ExecutionContext, Global, Injectable, Module } from '@nestjs/common';
import { hashField } from './field-crypto';
import { ApiError, type ApiRequest } from './http';
import { RedisConnection } from './redis';

type Rule = { name: string; ip: number; user?: number };
const standard = { name: 'api', ip: 240, user: 180 };
const strict: Record<string, Rule> = {
  '/auth/sms-code': { name: 'sms', ip: 20 },
  '/auth/refresh': { name: 'refresh', ip: 40 },
  '/admin/auth/login': { name: 'admin-login', ip: 10 },
  '/orders': { name: 'order', ip: 50, user: 15 },
  '/me/withdrawals': { name: 'withdraw', ip: 20, user: 6 },
  '/payments/notify/wechat': { name: 'payment-wechat', ip: 3000 },
  '/payments/notify/alipay': { name: 'payment-alipay', ip: 3000 },
  '/payments/wechat/notify': { name: 'payment-wechat', ip: 3000 },
  '/payments/alipay/notify': { name: 'payment-alipay', ip: 3000 },
  '/identity/face/redirect': { name: 'face-callback', ip: 600 },
  '/im/tencent/callback': { name: 'im-callback', ip: 2400 },
  '/identity/face/callback': { name: 'face-callback', ip: 2000 },
  '/iap/apple/notify': { name: 'apple-callback', ip: 2000 },
  '/im/callback': { name: 'im-callback', ip: 3000 },
};
const login: Rule = { name: 'login', ip: 20 };

@Injectable()
export class TrafficLimiter {
  constructor(private readonly redis: RedisConnection) {}

  async check(request: ApiRequest, userId?: string) {
    if (process.env.NODE_ENV !== 'production' && process.env.API_RATE_LIMIT_ENABLED !== 'true')
      return;
    if (!request.path.startsWith('/api/v1/')) return;
    const path = request.path.slice('/api/v1'.length).replace(/\/$/, '').toLowerCase();
    const rule =
      request.method === 'POST'
        ? path.startsWith('/auth/login/')
          ? login
          : (strict[path] ?? standard)
        : standard;
    const subject = userId ?? request.ip ?? request.socket.remoteAddress ?? 'unknown';
    const limit = userId ? (rule.user ?? standard.user) : rule.ip;
    const key = `traffic:${userId ? 'user' : 'ip'}:${rule.name}:${hashField('rate-limit', subject)}`;
    const allowed = await this.redis.eval(
      "local n=redis.call('incr',KEYS[1]); if n==1 then redis.call('expire',KEYS[1],60) end; return n",
      1,
      key,
    );
    if (Number(allowed) > limit) throw new ApiError(42901, '操作过于频繁，请稍后重试');
  }
}

@Injectable()
export class TrafficGuard implements CanActivate {
  constructor(private readonly traffic: TrafficLimiter) {}
  async canActivate(context: ExecutionContext) {
    await this.traffic.check(context.switchToHttp().getRequest<ApiRequest>());
    return true;
  }
}

@Global()
@Module({ providers: [TrafficLimiter, TrafficGuard], exports: [TrafficLimiter, TrafficGuard] })
export class TrafficModule {}
