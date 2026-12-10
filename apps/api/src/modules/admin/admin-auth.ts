import { randomBytes } from 'node:crypto';
import {
  Body,
  CanActivate,
  Controller,
  createParamDecorator,
  type ExecutionContext,
  Get,
  Header,
  HttpCode,
  Injectable,
  Post,
  Req,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { Database } from '../../common/database';
import { checkPassword, decryptField, hashField, hashPassword } from '../../common/field-crypto';
import { ApiError, type ApiRequest } from '../../common/http';
import { RedisConnection } from '../../common/redis';
import { TrafficLimiter } from '../../common/traffic';
import { AdminAudit, type AdminActor, type AdminRole } from './admin-audit';
import { verifyTotp } from './totp';

const roleKey = Symbol('adminRoles');
export const AdminRoles = (...roles: AdminRole[]) => SetMetadata(roleKey, roles);
type AdminRequest = ApiRequest & { admin?: AdminActor };
const sessionSeconds = 8 * 3600;
const dummyPassword = hashPassword(randomBytes(32).toString('hex'));

class AdminLoginDto {
  @Matches(/^[A-Za-z][A-Za-z0-9_.-]{1,63}$/)
  username!: string;

  @IsString()
  @Length(1, 128)
  password!: string;

  @IsOptional()
  @Matches(/^\d{6}$/)
  totp_code?: string;
}

export const CurrentAdmin = createParamDecorator(
  (_data: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<AdminRequest>().admin,
);

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly db: Database,
    private readonly reflector: Reflector,
    private readonly traffic: TrafficLimiter,
  ) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AdminRequest>();
    context.switchToHttp().getResponse().setHeader('Cache-Control', 'no-store');
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw new ApiError(40101, '请登录管理后台');
    let session = this.db
      .selectFrom('admin_sessions as s')
      .innerJoin('admin_accounts as a', 'a.user_id', 's.admin_id')
      .innerJoin('users as u', 'u.id', 'a.user_id')
      .select(['a.user_id as id', 'a.username', 'a.role', 's.id as sessionId'])
      .where('s.token_hash', '=', hashField('admin-session', token))
      .where('s.revoked_at', 'is', null)
      .where('s.expires_at', '>', new Date())
      .where('a.enabled', '=', true)
      .where('u.role', '=', 'admin')
      .where('u.status', '=', 'active');
    if (process.env.NODE_ENV === 'production') {
      session = session
        .where('a.totp_secret_enc', 'is not', null)
        .where('s.mfa_verified_at', 'is not', null);
    }
    const admin = await session.executeTakeFirst();
    if (!admin) throw new ApiError(40101, '管理员会话已失效');
    req.loggingUserId = admin.id;
    await this.traffic.check(req, admin.id);
    const role = admin.role as AdminRole;
    const allowed = this.reflector.getAllAndOverride<AdminRole[]>(roleKey, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (role !== 'super_admin' && allowed && !allowed.includes(role))
      throw new ApiError(40302, '当前管理员角色无权限');
    req.admin = { ...admin, role, requestId: req.requestId };
    return true;
  }
}

@Injectable()
export class AdminAuthService {
  constructor(
    private readonly db: Database,
    private readonly audit: AdminAudit,
    private readonly redis: RedisConnection,
  ) {}

  private async loginAttempts(key: string) {
    return Number(
      await this.redis.eval(
        "local n=redis.call('incr',KEYS[1]); if redis.call('ttl',KEYS[1])==-1 then redis.call('expire',KEYS[1],900) end; return n",
        1,
        key,
      ),
    );
  }

  async login(dto: AdminLoginDto, req: ApiRequest) {
    const username = dto.username.toLowerCase();
    const ipKey = `admin:login:${hashField('admin-login', req.ip ?? req.socket.remoteAddress ?? 'unknown')}`;
    const accountKey = `admin:login:account:${hashField('admin-login-account', username)}`;
    if ((await this.loginAttempts(ipKey)) > 20 || (await this.loginAttempts(accountKey)) > 5) {
      throw new ApiError(42901, '登录尝试过于频繁');
    }
    const invalid = () => new ApiError(40101, '管理员账号、密码或动态验证码错误');
    const found = await this.db
      .selectFrom('admin_accounts as a')
      .innerJoin('users as u', 'u.id', 'a.user_id')
      .select([
        'a.user_id as id',
        'a.role',
        'a.enabled',
        'a.password_hash',
        'a.totp_secret_enc',
        'u.status',
      ])
      .where('a.username', '=', username)
      .where('u.role', '=', 'admin')
      .executeTakeFirst();
    const valid = await checkPassword(dto.password, found?.password_hash ?? dummyPassword);
    if (!found?.enabled || found.status !== 'active' || !valid) throw invalid();
    const now = new Date();
    const encrypted = found.totp_secret_enc;
    const step =
      encrypted && dto.totp_code
        ? verifyTotp(decryptField(encrypted), dto.totp_code, now)
        : undefined;
    if ((encrypted || process.env.NODE_ENV === 'production') && step === undefined) throw invalid();
    const token = randomBytes(32).toString('base64url');
    const expires = new Date(now.getTime() + sessionSeconds * 1000);
    await this.db.transaction().execute(async (tx) => {
      if (step !== undefined) {
        const updated = await tx
          .updateTable('admin_accounts')
          .set({ last_totp_step: step.toString() })
          .where('user_id', '=', found.id)
          .where('enabled', '=', true)
          .where('totp_secret_enc', '=', encrypted)
          .where('password_hash', '=', found.password_hash)
          .where((eb) =>
            eb.or([eb('last_totp_step', 'is', null), eb('last_totp_step', '<', step.toString())]),
          )
          .executeTakeFirst();
        if (updated.numUpdatedRows !== 1n) throw invalid();
      }
      await tx
        .insertInto('admin_sessions')
        .values({
          admin_id: found.id,
          token_hash: hashField('admin-session', token),
          expires_at: expires,
          mfa_verified_at: step === undefined ? null : now,
        })
        .execute();
      await this.audit.record(
        tx,
        { id: found.id, requestId: req.requestId },
        'login',
        'admin',
        found.id,
      );
    });
    // Keep every failed reservation in the account window, including concurrent failures.
    await this.redis
      .eval(
        "local n=tonumber(redis.call('get',KEYS[1])); if n and n>0 then redis.call('decr',KEYS[1]) end",
        1,
        accountKey,
      )
      .catch(() => undefined);
    return {
      access_token: token,
      expires_at: expires,
      admin: { id: found.id, username, role: found.role },
    };
  }

  logout(actor: AdminActor) {
    return this.audit.run(actor, 'logout', 'admin', actor.id, async (tx) => {
      await tx
        .updateTable('admin_sessions')
        .set({ revoked_at: new Date() })
        .where('id', '=', actor.sessionId)
        .where('admin_id', '=', actor.id)
        .where('revoked_at', 'is', null)
        .execute();
      return { logged_out: true };
    });
  }
}

@ApiTags('Admin Auth')
@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly auth: AdminAuthService) {}

  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  login(@Body() dto: AdminLoginDto, @Req() request: ApiRequest) {
    return this.auth.login(dto, request);
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  current(@CurrentAdmin() actor: AdminActor) {
    return { id: actor.id, username: actor.username, role: actor.role };
  }

  @Post('logout')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  logout(@CurrentAdmin() actor: AdminActor) {
    return this.auth.logout(actor);
  }
}
