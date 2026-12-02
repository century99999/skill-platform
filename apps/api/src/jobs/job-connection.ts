import { requiredEnv } from '../common/env';

export function jobPrefix() {
  return process.env.BULLMQ_PREFIX ?? 'skill-platform';
}

export function jobConnection() {
  const redis = new URL(requiredEnv('REDIS_URL'));
  return {
    host: redis.hostname,
    port: Number(redis.port || 6379),
    username: redis.username ? decodeURIComponent(redis.username) : undefined,
    password: redis.password ? decodeURIComponent(redis.password) : undefined,
    db: Number(redis.pathname.slice(1) || 0),
    tls: redis.protocol === 'rediss:' ? {} : undefined,
  };
}
