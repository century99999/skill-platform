import { Injectable, Logger } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { Database } from './database';
import type { DB, JsonValue } from './database.generated';
import { hashField } from './field-crypto';
import { ApiError } from './http';
import { RedisConnection } from './redis';

const lifetimeSeconds = 24 * 60 * 60;

type Stored<T> = { fingerprint: string; result: T; expires: number };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null || value instanceof Date) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, canonical(entry)]),
  );
}

@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);

  constructor(
    private readonly db: Database,
    private readonly redis: RedisConnection,
  ) {}

  async run<T>(
    userId: string,
    scope: string,
    suppliedKey: string | undefined,
    input: unknown,
    action: (tx: Transaction<DB>) => Promise<T | ApiError>,
  ) {
    if (!suppliedKey || !/^[A-Za-z0-9_.-]{1,128}$/.test(suppliedKey)) {
      throw new ApiError(40001, '需要有效的 Idempotency-Key');
    }
    const keyHash = hashField('idempotency-key', JSON.stringify([userId, scope, suppliedKey]));
    const fingerprint = hashField('idempotency-body', JSON.stringify(canonical(input)) ?? '');
    const redisKey = `idem:${keyHash}`;
    let cached: string | null = null;
    try {
      cached = await this.redis.get(redisKey);
    } catch {
      this.logger.warn('Idempotency cache unavailable');
    }
    if (cached) {
      const stored = JSON.parse(cached) as Stored<T>;
      if (stored.expires > Date.now()) return this.sameRequest(stored, fingerprint);
    }

    const stored = await this.db
      .transaction()
      .execute(async (tx): Promise<Stored<T> | ApiError> => {
        await sql`select pg_advisory_xact_lock(hashtextextended(${keyHash}, 1))`.execute(tx);
        const current = await tx
          .selectFrom('request_idempotency')
          .selectAll()
          .where('key_hash', '=', keyHash)
          .where('expires_at', '>', new Date())
          .executeTakeFirst();
        if (current) {
          const saved = {
            fingerprint: current.request_hash,
            result: current.response as T,
            expires: current.expires_at.getTime(),
          };
          this.sameRequest(saved, fingerprint);
          return saved;
        }

        const result = await action(tx);
        if (result instanceof ApiError) return result;
        const expires = Date.now() + lifetimeSeconds * 1000;
        const serialized = JSON.stringify(result);
        const values = {
          request_hash: fingerprint,
          response: sql<JsonValue>`${serialized}::jsonb`,
          expires_at: new Date(expires),
        };
        await tx
          .insertInto('request_idempotency')
          .values({ key_hash: keyHash, ...values })
          .onConflict((conflict) => conflict.column('key_hash').doUpdateSet(values))
          .execute();
        return { fingerprint, result, expires };
      });

    if (stored instanceof ApiError) throw stored;

    try {
      await this.redis.set(
        redisKey,
        JSON.stringify(stored),
        'PX',
        Math.max(1, stored.expires - Date.now()),
      );
    } catch {
      this.logger.warn('Idempotency cache unavailable');
    }
    return stored.result;
  }

  async pruneExpired(now: Date) {
    await this.db.deleteFrom('request_idempotency').where('expires_at', '<=', now).execute();
  }

  private sameRequest<T>(record: Stored<T>, fingerprint: string) {
    if (record.fingerprint !== fingerprint) throw new ApiError(40901, '幂等键已用于其他请求参数');
    return record.result;
  }
}
