import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  Injectable,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from './auth';
import { Database } from './database';
import { ApiError, type ApiRequest } from './http';

@Injectable()
export class VerifiedGuard implements CanActivate {
  constructor(private readonly db: Database) {}

  async canActivate(context: ExecutionContext) {
    const actor = context.switchToHttp().getRequest<ApiRequest>().actor;
    if (!actor) throw new ApiError(40101, '请先登录');

    const verified = await this.db
      .selectFrom('identity_verifications')
      .select('id')
      .where('user_id', '=', actor.sub)
      .where('status', '=', 'passed')
      .executeTakeFirst();
    if (!verified) throw new ApiError(40301, '请先完成实名认证');
    return true;
  }
}

export function RequireVerified() {
  return applyDecorators(ApiBearerAuth(), UseGuards(JwtAuthGuard, VerifiedGuard));
}
