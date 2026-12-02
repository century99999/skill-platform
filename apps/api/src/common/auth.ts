import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  Module,
} from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Database } from './database';
import { jwtAccessSecret } from './env';
import { Actor, ApiError, ApiRequest } from './http';
import { TrafficLimiter } from './traffic';

const audience = 'skill-platform-app';
const issuer = 'skill-platform';
export const ACCESS_SECONDS = 2 * 60 * 60;

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly database: Database,
    private readonly traffic: TrafficLimiter,
  ) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<ApiRequest>();
    const token = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) {
      throw new ApiError(40101, '请先登录');
    }
    let actor: Actor;
    try {
      actor = await this.jwt.verifyAsync<Actor>(token, { audience, issuer, algorithms: ['HS256'] });
    } catch {
      throw new ApiError(40101, '登录凭证无效或已过期');
    }
    if (
      typeof actor.sub !== 'string' ||
      !/^[1-9][0-9]{0,18}$/.test(actor.sub) ||
      actor.role !== 'user' ||
      typeof actor.sid !== 'string' ||
      !/^[1-9][0-9]{0,18}$/.test(actor.sid)
    ) {
      throw new ApiError(40101, '登录凭证无效');
    }
    const session = await this.database
      .selectFrom('refresh_tokens')
      .innerJoin('users', 'users.id', 'refresh_tokens.user_id')
      .select('refresh_tokens.id')
      .where('refresh_tokens.id', '=', actor.sid)
      .where('refresh_tokens.user_id', '=', actor.sub)
      .where('refresh_tokens.revoked_at', 'is', null)
      .where('refresh_tokens.expires_at', '>', new Date())
      .where('users.role', '=', 'user')
      .where('users.status', 'in', ['active', 'deleting'])
      .executeTakeFirst();
    if (!session) throw new ApiError(40101, '登录会话已结束');
    req.actor = actor;
    await this.traffic.check(req, actor.sub);
    return true;
  }
}

export const CurrentActor = createParamDecorator(
  (_data: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<ApiRequest>().actor,
);

@Injectable()
export class OptionalJwtGuard extends JwtAuthGuard {
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<ApiRequest>();
    if (!request.headers.authorization) return true;
    return super.canActivate(context);
  }
}

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: jwtAccessSecret(),
        signOptions: { algorithm: 'HS256', expiresIn: ACCESS_SECONDS, audience, issuer },
      }),
    }),
  ],
  providers: [JwtAuthGuard, OptionalJwtGuard],
  exports: [JwtAuthGuard, OptionalJwtGuard, JwtModule],
})
export class AuthModule {}
