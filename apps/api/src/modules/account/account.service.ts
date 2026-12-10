import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { sql, type Selectable, type Transaction } from 'kysely';
import { ACCESS_SECONDS } from '../../common/auth';
import { awardGradeTask } from '../../common/grade-tasks';
import { Database } from '../../common/database';
import type { DB, Users } from '../../common/database.generated';
import {
  checkPassword,
  decryptField,
  derivePassword,
  encryptField,
  hashField,
  hashPassword,
} from '../../common/field-crypto';
import { type Actor, ApiError } from '../../common/http';
import { RedisConnection } from '../../common/redis';
import { AccountProviders, type OAuthProviderName } from '../../providers/account.providers';
import { ContentAudit } from '../../providers/content-audit.provider';
import type {
  ChangePasswordDto,
  ChangePhoneDto,
  InitProfileDto,
  ResetPasswordDto,
  SmsLoginDto,
} from './account.dto';
import { SmsService } from './sms.service';

const refreshSeconds = 30 * 24 * 60 * 60;
const passwordFallback = hashPassword(randomBytes(32).toString('base64url'));
const loginLimiter = `
local total = redis.call('INCR', KEYS[1])
if total == 1 then redis.call('EXPIRE', KEYS[1], 900) end
return total
`;

type Binding = { bind_token?: string; phone?: string; sms_code?: string };
type User = Selectable<Users>;

@Injectable()
export class AccountService {
  constructor(
    private readonly db: Database,
    private readonly jwt: JwtService,
    private readonly redis: RedisConnection,
    private readonly sms: SmsService,
    private readonly providers: AccountProviders,
    private readonly contentAudit: ContentAudit,
  ) {}

  async loginSms(body: SmsLoginDto, deviceId?: string) {
    await this.sms.verify(body.phone, 'registration', body.code);
    return this.db.transaction().execute(async (tx) => {
      const user = await this.findOrCreate(tx, body.phone);
      return this.issue(tx, user, deviceId);
    });
  }

  async loginPassword(phone: string, password: string, ip: string, deviceId?: string) {
    const digest = hashField('phone', phone);
    const key = `auth:password:${digest}:${hashField('request-ip', ip)}`;
    const attempts = await this.redis.eval(loginLimiter, 1, key);
    if (Number(attempts) > 10) throw new ApiError(42901, '登录尝试过于频繁');

    const user = await this.db
      .selectFrom('users')
      .selectAll()
      .where('phone_hash', '=', digest)
      .executeTakeFirst();
    const valid = await checkPassword(password, user?.password_hash ?? passwordFallback);
    if (!valid || !user?.password_hash) throw new ApiError(40101, '手机号或密码错误');

    const tokens = await this.db.transaction().execute(async (tx) => {
      const locked = await this.lockUser(tx, user.id);
      if (locked.phone_hash !== digest || locked.password_hash !== user.password_hash) {
        throw new ApiError(40101, '手机号或密码错误');
      }
      return this.issue(tx, locked, deviceId);
    });
    await this.redis.del(key);
    return tokens;
  }

  async appleNonce() {
    const nonce = randomBytes(32).toString('hex');
    await this.redis.set(`oauth:apple:nonce:${nonce}`, '1', 'EX', 300);
    return { nonce, expires_in: 300 };
  }

  async loginOAuth(
    provider: OAuthProviderName,
    proof: string | undefined,
    binding: Binding,
    deviceId?: string,
    nonce?: string,
  ) {
    if (binding.bind_token) {
      if (proof !== undefined || nonce !== undefined || !binding.phone || !binding.sms_code) {
        throw new ApiError(40001, '绑定手机需要绑定凭证、手机号和验证码');
      }
      return this.bindOAuth(
        provider,
        binding.bind_token,
        binding.phone,
        binding.sms_code,
        deviceId,
      );
    }
    if (!proof || binding.phone !== undefined || binding.sms_code !== undefined) {
      throw new ApiError(40001, '请提供第三方登录凭证');
    }

    const external = await this.providers.oauth.identify(provider, proof, nonce);
    if (provider === 'apple' && process.env.OAUTH_PROVIDER === 'real') {
      if (!nonce || !(await this.redis.getdel(`oauth:apple:nonce:${nonce}`)))
        throw new ApiError(40101, 'Apple 登录请求已失效');
    }
    const openId = hashField(`oauth:${provider}`, external);
    const link = await this.db
      .selectFrom('user_oauth')
      .select('user_id')
      .where('provider', '=', provider)
      .where('open_id', '=', openId)
      .executeTakeFirst();
    if (link) {
      return this.db.transaction().execute(async (tx) => {
        const user = await this.lockUser(tx, link.user_id);
        return this.issue(tx, user, deviceId);
      });
    }
    const challenge = randomBytes(32).toString('base64url');
    await this.redis.set(this.bindKey(provider, challenge), openId, 'EX', 300);
    return { need_bind_phone: true, bind_token: challenge, expires_in: 300 };
  }

  async refresh(token: string) {
    const tokenHash = hashField('refresh-token', token);
    const current = await this.db
      .selectFrom('refresh_tokens')
      .select(['id', 'user_id'])
      .where('token_hash', '=', tokenHash)
      .executeTakeFirst();
    if (!current) throw new ApiError(40101, '刷新令牌无效或已过期');

    return this.db.transaction().execute(async (tx) => {
      const user = await this.lockUser(tx, current.user_id);
      const rotated = await tx
        .updateTable('refresh_tokens')
        .set({ revoked_at: new Date() })
        .where('id', '=', current.id)
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', new Date())
        .returning('device_id')
        .executeTakeFirst();
      if (!rotated) throw new ApiError(40101, '刷新令牌无效或已过期');
      return this.issue(tx, user, rotated.device_id ?? undefined);
    });
  }

  async logout(actor: Actor) {
    await this.db
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date() })
      .where('id', '=', actor.sid)
      .where('user_id', '=', actor.sub)
      .where('revoked_at', 'is', null)
      .execute();
    return { logged_out: true };
  }

  async initProfile(actor: Actor, body: InitProfileDto) {
    const nickname = body.nickname.trim();
    const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (!nickname || (body.birthday && body.birthday > today)) {
      throw new ApiError(40001, '昵称或出生日期无效');
    }
    const pending = await this.db.transaction().execute(async (tx) => {
      const context = { scope: 'init_profile', user: actor.sub };
      const pendingNickname = await this.contentAudit.submission(tx, context, 'text', nickname);
      const pendingAvatar = body.avatar_url
        ? await this.contentAudit.submission(tx, context, 'image', body.avatar_url)
        : undefined;
      if (pendingNickname || pendingAvatar) return pendingNickname ?? pendingAvatar;
      const user = await tx
        .updateTable('users')
        .set({
          nickname,
          gender: body.gender,
          avatar_url: body.avatar_url ?? null,
          birthday: body.birthday ?? null,
          profile_initialized_at: new Date(),
          updated_at: new Date(),
        })
        .where('id', '=', actor.sub)
        .where('status', '=', 'active')
        .where('profile_initialized_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      if (!user) throw new ApiError(40901, '资料已初始化或当前状态无法修改');
      await awardGradeTask(tx, actor.sub, 'complete_profile', 'profile');
    });
    if (pending) throw pending;
    return this.me(actor);
  }

  async changePassword(actor: Actor, body: ChangePasswordDto) {
    const password = await derivePassword(body.new_password);
    await this.db.transaction().execute(async (tx) => {
      const user = await this.lockUser(tx, actor.sub);
      this.requireActive(user);
      await this.sms.verifyDigest(user.phone_hash, 'reset', body.code);
      await tx
        .updateTable('users')
        .set({ password_hash: password, updated_at: new Date() })
        .where('id', '=', user.id)
        .execute();
      await this.revokeOtherSessions(tx, user.id, actor.sid);
    });
    return { password_changed: true };
  }

  async resetPassword(body: ResetPasswordDto) {
    const password = await derivePassword(body.new_password);
    const phoneHash = hashField('phone', body.phone);
    await this.sms.verifyDigest(phoneHash, 'reset', body.code);
    await this.db.transaction().execute(async (tx) => {
      const user = await tx
        .updateTable('users')
        .set({ password_hash: password, updated_at: new Date() })
        .where('phone_hash', '=', phoneHash)
        .where('role', '=', 'user')
        .where('status', '=', 'active')
        .returning('id')
        .executeTakeFirst();
      if (user) await this.revokeOtherSessions(tx, user.id);
    });
    return { password_changed: true };
  }

  async changePhone(actor: Actor, body: ChangePhoneDto) {
    const phoneHash = hashField('phone', body.new_phone);
    try {
      await this.db.transaction().execute(async (tx) => {
        const user = await this.lockUser(tx, actor.sub);
        this.requireActive(user);
        if (user.phone_hash === phoneHash) throw new ApiError(40001, '新手机号必须不同');
        await this.sms.verifyPhoneChange(user.phone_hash, body.old_code, phoneHash, body.new_code);
        await tx
          .updateTable('users')
          .set({
            phone_enc: encryptField(body.new_phone),
            phone_hash: phoneHash,
            updated_at: new Date(),
          })
          .where('id', '=', user.id)
          .execute();
        await this.revokeOtherSessions(tx, user.id, actor.sid);
      });
    } catch (error: unknown) {
      if ((error as { code?: string })?.code === '23505') {
        throw new ApiError(40901, '新手机号已被使用');
      }
      throw error;
    }
    return { phone_changed: true };
  }

  async me(actor: Actor) {
    const user = await this.db
      .selectFrom('users')
      .leftJoin('user_grades', 'user_grades.user_id', 'users.id')
      .leftJoin('grade_levels', 'grade_levels.level', 'user_grades.level')
      .select([
        'users.id',
        'users.nickname',
        'users.avatar_url',
        'users.gender',
        'users.city_code',
        'users.bio',
        'users.status',
        'users.is_expert',
        'users.vip_level',
        'users.vip_expires_at',
        'users.profile_initialized_at',
        'users.phone_enc',
        'user_grades.score',
        'user_grades.level',
        'grade_levels.name as grade_name',
      ])
      .select(sql<string | null>`users.birthday::text`.as('birthday'))
      .select((eb) =>
        eb
          .exists(
            eb
              .selectFrom('identity_verifications')
              .select('id')
              .whereRef('identity_verifications.user_id', '=', 'users.id')
              .where('status', '=', 'passed'),
          )
          .as('is_verified'),
      )
      .where('users.id', '=', actor.sub)
      .executeTakeFirstOrThrow();
    const { phone_enc, level, grade_name, score, profile_initialized_at, ...profile } = user;
    const phone = decryptField(phone_enc);
    return {
      ...profile,
      phone_masked: `${phone.slice(0, 3)}****${phone.slice(-4)}`,
      profile_initialized: profile_initialized_at !== null,
      grade: { level: level ?? 0, name: grade_name ?? '新手', score: score ?? 0 },
    };
  }

  private async bindOAuth(
    provider: OAuthProviderName,
    token: string,
    phone: string,
    code: string,
    deviceId?: string,
  ) {
    const key = this.bindKey(provider, token);
    if (!(await this.redis.exists(key))) throw new ApiError(40101, '绑定凭证无效或已过期');
    await this.sms.verify(phone, 'registration', code);
    const openId = await this.redis.getdel(key);
    if (!openId) throw new ApiError(40101, '绑定凭证无效或已过期');

    return this.db.transaction().execute(async (tx) => {
      const user = await this.findOrCreate(tx, phone);
      const inserted = await tx
        .insertInto('user_oauth')
        .values({
          user_id: user.id,
          provider,
          open_id: openId,
        })
        .onConflict((oc) => oc.columns(['provider', 'open_id']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!inserted) {
        const existing = await tx
          .selectFrom('user_oauth')
          .select('user_id')
          .where('provider', '=', provider)
          .where('open_id', '=', openId)
          .executeTakeFirstOrThrow();
        if (existing.user_id !== user.id) throw new ApiError(40901, '第三方账号已绑定');
      }
      return this.issue(tx, user, deviceId);
    });
  }

  private bindKey(provider: OAuthProviderName, token: string) {
    return `auth:bind:${provider}:${hashField('oauth-bind', token)}`;
  }

  private async findOrCreate(tx: Transaction<DB>, phone: string) {
    const digest = hashField('phone', phone);
    const row = await tx
      .insertInto('users')
      .values({
        phone_hash: digest,
        phone_enc: encryptField(phone),
        nickname: '新用户',
      })
      .onConflict((oc) => oc.column('phone_hash').doNothing())
      .returningAll()
      .executeTakeFirst();
    if (row) {
      await tx.insertInto('wallets').values({ user_id: row.id }).execute();
      await tx.insertInto('user_settings').values({ user_id: row.id }).execute();
      const grade = await tx
        .selectFrom('grade_levels')
        .select('level')
        .where('level', '=', 0)
        .executeTakeFirst();
      if (grade) await tx.insertInto('user_grades').values({ user_id: row.id }).execute();
      return row;
    }
    return tx
      .selectFrom('users')
      .selectAll()
      .where('phone_hash', '=', digest)
      .forUpdate()
      .executeTakeFirstOrThrow();
  }

  private async lockUser(tx: Transaction<DB>, id: string) {
    const user = await tx
      .selectFrom('users')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!user || user.role !== 'user' || !['active', 'deleting'].includes(user.status)) {
      throw new ApiError(40101, '账号不可登录');
    }
    return user;
  }

  private requireActive(user: User) {
    if (user.status !== 'active') throw new ApiError(40901, '账号处于注销冷静期');
  }

  private async revokeOtherSessions(tx: Transaction<DB>, userId: string, except?: string) {
    let query = tx
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date() })
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null);
    if (except) query = query.where('id', '!=', except);
    await query.execute();
  }

  private async issue(tx: Transaction<DB>, user: User, deviceId?: string) {
    if (user.role !== 'user' || !['active', 'deleting'].includes(user.status)) {
      throw new ApiError(40101, '账号不可登录');
    }
    const token = randomBytes(32).toString('base64url');
    const session = await tx
      .insertInto('refresh_tokens')
      .values({
        user_id: user.id,
        token_hash: hashField('refresh-token', token),
        device_id: deviceId ?? null,
        expires_at: new Date(Date.now() + refreshSeconds * 1000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const accessToken = await this.jwt.signAsync({ sub: user.id, role: 'user', sid: session.id });
    return {
      user_id: user.id,
      access_token: accessToken,
      refresh_token: token,
      expires_in: ACCESS_SECONDS,
      refresh_expires_in: refreshSeconds,
      profile_initialized: user.profile_initialized_at !== null,
    };
  }
}
