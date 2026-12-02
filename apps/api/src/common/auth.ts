import { CanActivate, ExecutionContext, Injectable, Module } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { jwtAccessSecret } from './env';
import { Actor, ApiError, ApiRequest } from './http';

const audience = 'skill-platform-app';
const issuer = 'skill-platform';
export const ACCESS_SECONDS = 2 * 60 * 60;

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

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
      !/^[1-9][0-9]*$/.test(actor.sub) ||
      actor.role !== 'user' ||
      !/^[1-9][0-9]*$/.test(actor.sid)
    ) {
      throw new ApiError(40101, '登录凭证无效');
    }
    req.actor = actor;
    return true;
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
  providers: [JwtAuthGuard],
  exports: [JwtAuthGuard, JwtModule],
})
export class AuthModule {}
