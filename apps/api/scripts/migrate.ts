import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Client } from 'pg';
import { requiredEnv } from '../src/common/env';

const directory = process.env.DB_MIGRATIONS_DIR
  ? resolve(process.env.DB_MIGRATIONS_DIR)
  : resolve(__dirname, '../../../db/migrations');
const migrationLock = 12039301;

async function connect() {
  for (let attempt = 1; ; attempt++) {
    const client = new Client({
      connectionString: requiredEnv('DATABASE_URL'),
      connectionTimeoutMillis: 3000,
    });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end();
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 20 || !['ECONNREFUSED', 'ECONNRESET', '57P03'].includes(code ?? '')) {
        throw error;
      }
      await wait(1000);
    }
  }
}

async function migrate() {
  const pending = (await readdir(directory))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (new Set(pending.map((name) => name.slice(0, 4))).size !== pending.length) {
    throw new Error('Duplicate migration version');
  }

  const client = await connect();
  try {
    await client.query('select pg_advisory_lock($1)', [migrationLock]);
    await client.query(`
      create table if not exists schema_migrations (
        version text primary key,
        checksum text not null,
        executed_at timestamptz not null default now()
      )
    `);
    const executed = await client.query<{ version: string; checksum: string }>(
      'select version, checksum from schema_migrations order by version',
    );
    for (const [index, entry] of executed.rows.entries()) {
      if (pending[index] !== entry.version) {
        throw new Error(`Migration history mismatch: ${entry.version}`);
      }
    }

    for (const [index, name] of pending.entries()) {
      const source = await readFile(resolve(directory, name), 'utf8');
      const checksum = createHash('sha256').update(source).digest('hex');
      const existing = executed.rows[index];
      if (existing) {
        if (existing.checksum !== checksum) {
          throw new Error(`Executed migration was modified: ${name}`);
        }
        continue;
      }
      await client.query('begin');
      try {
        await client.query(source);
        await client.query('insert into schema_migrations (version, checksum) values ($1, $2)', [
          name,
          checksum,
        ]);
        await client.query('commit');
        console.log(`Applied ${name}`);
      } catch (error) {
        await client.query('rollback');
        throw error;
      }
    }
    console.log('Database migrations are up to date.');
  } finally {
    await client.end();
  }
}

void migrate().catch((error: unknown) => {
  if (process.env.NODE_ENV === 'production') {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    console.error(
      'Database migration failed.',
      typeof code === 'string' && /^[\w]{1,20}$/.test(code) ? code : 'UNKNOWN',
    );
  } else console.error('Database migration failed.', error);
  process.exitCode = 1;
});
