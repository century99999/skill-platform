import { Injectable } from '@nestjs/common';
import { hashField } from '../../common/field-crypto';
import { ApiError } from '../../common/http';
import { RedisConnection } from '../../common/redis';
import { AccountProviders } from '../../providers/account.providers';
import type { SmsScene } from './account.dto';

const reserve = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
if tonumber(redis.call('GET', KEYS[2]) or '0') >= 10 then return 0 end
if tonumber(redis.call('GET', KEYS[3]) or '0') >= 30 then return 0 end
redis.call('SET', KEYS[1], '1', 'EX', 60)
if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], 86400) end
if redis.call('INCR', KEYS[3]) == 1 then redis.call('EXPIRE', KEYS[3], 3600) end
return 1
`;

const consume = `
for _, key in ipairs(KEYS) do
  local correct = redis.call('HGET', key, 'proof')
  if correct == ARGV[1] then
    redis.call('DEL', unpack(KEYS))
    return 1
  end
end
for _, key in ipairs(KEYS) do
  if redis.call('EXISTS', key) == 1 then
    if redis.call('HINCRBY', key, 'attempts', 1) >= 5 then redis.call('DEL', key) end
  end
end
return 0
`;

const consumePair = `
local valid = true
for i, key in ipairs(KEYS) do
  if redis.call('HGET', key, 'proof') ~= ARGV[i] then
    valid = false
    if redis.call('EXISTS', key) == 1 then
      if redis.call('HINCRBY', key, 'attempts', 1) >= 5 then redis.call('DEL', key) end
    end
  end
end
if not valid then return 0 end
redis.call('DEL', unpack(KEYS))
return 1
`;

@Injectable()
export class SmsService {
  constructor(
    private readonly redis: RedisConnection,
    private readonly providers: AccountProviders,
  ) {}

  async send(phone: string, scene: SmsScene, ip: string) {
    const digest = hashField('phone', phone);
    const hour = new Date(Date.now() + 8 * 3600 * 1000).toISOString();
    const accepted = await this.redis.eval(
      reserve,
      3,
      `sms:cooldown:${digest}`,
      `sms:day:${hour.slice(0, 10)}:${digest}`,
      `sms:hour:${hour.slice(0, 13)}:${hashField('request-ip', ip)}`,
    );
    if (accepted !== 1) throw new ApiError(42901, '验证码发送过于频繁');

    const value = this.providers.sms.createCode();
    const key = this.key(digest, scene);
    await this.providers.sms.send(phone, value);
    const result = await this.redis
      .multi()
      .hset(key, 'proof', this.proof(digest, value), 'attempts', 0)
      .expire(key, 300)
      .exec();
    if (!result || result.some(([error]) => error)) {
      throw new ApiError(50000, '验证码服务暂不可用');
    }
    return { expires_in: 300, resend_after: 60 };
  }

  async verify(phone: string, scene: SmsScene | 'registration', value: string) {
    return this.verifyDigest(hashField('phone', phone), scene, value);
  }

  async verifyDigest(digest: string, scene: SmsScene | 'registration', value: string) {
    const scenes: SmsScene[] = scene === 'registration' ? ['login', 'register'] : [scene];
    const keys = scenes.map((item) => this.key(digest, item));
    const success = await this.redis.eval(consume, keys.length, ...keys, this.proof(digest, value));
    if (success !== 1) throw new ApiError(40001, '验证码错误或已过期');
  }

  async verifyPhoneChange(
    oldDigest: string,
    oldValue: string,
    newDigest: string,
    newValue: string,
  ) {
    const success = await this.redis.eval(
      consumePair,
      2,
      this.key(oldDigest, 'change_phone'),
      this.key(newDigest, 'change_phone'),
      this.proof(oldDigest, oldValue),
      this.proof(newDigest, newValue),
    );
    if (success !== 1) throw new ApiError(40001, '验证码错误或已过期');
  }

  private key(digest: string, scene: SmsScene) {
    return `sms:code:${scene}:${digest}`;
  }

  private proof(digest: string, value: string) {
    return hashField('sms-proof', `${digest}:${value}`);
  }
}
