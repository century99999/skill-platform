import { Global, Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { DB } from './database.generated';
import { requiredEnv } from './env';

@Injectable()
export class Database extends Kysely<DB> implements OnApplicationShutdown {
  constructor() {
    super({
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: requiredEnv('DATABASE_URL'),
          connectionTimeoutMillis: 3000,
          max: Number(process.env.DB_POOL_MAX) || 15,
        }),
      }),
    });
  }

  async onApplicationShutdown() {
    await this.destroy();
  }
}

@Global()
@Module({ providers: [Database], exports: [Database] })
export class DatabaseModule {}
