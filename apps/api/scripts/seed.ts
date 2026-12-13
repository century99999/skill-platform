import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { requiredEnv } from '../src/common/env';
import { encryptField, hashField, hashPassword } from '../src/common/field-crypto';

const accounts = [
  { phone: '19900000001', nickname: '开发测试用户', role: 'user', expert: false },
  { phone: '19900000002', nickname: '开发测试达人', role: 'user', expert: true },
  {
    phone: '19900000003',
    nickname: '开发测试管理员',
    role: 'admin',
    expert: false,
    username: 'admin',
    adminRole: 'super_admin',
  },
  {
    phone: '19900000004',
    nickname: '开发测试审核员',
    role: 'admin',
    expert: false,
    username: 'reviewer',
    adminRole: 'reviewer',
  },
  {
    phone: '19900000005',
    nickname: '开发测试财务',
    role: 'admin',
    expert: false,
    username: 'finance',
    adminRole: 'finance',
  },
  {
    phone: '19900000006',
    nickname: '开发测试客服',
    role: 'admin',
    expert: false,
    username: 'support',
    adminRole: 'support',
  },
] as const;

async function seed() {
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) {
    throw new Error('Development seeds require NODE_ENV=development or test.');
  }

  const source = await readFile(
    resolve(__dirname, '../../../db/seeds/0001_development.sql'),
    'utf8',
  );
  const client = new Client({
    connectionString: requiredEnv('DATABASE_URL'),
    connectionTimeoutMillis: 3000,
  });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(12039301)');
    await client.query(source);

    for (const account of accounts) {
      const phoneHash = hashField('phone', account.phone);
      const inserted = await client.query<{ id: string }>(
        `insert into users (phone_enc, phone_hash, password_hash, nickname, role, is_expert, city_code)
         values ($1, $2, $3, $4, $5, $6, '310100')
         on conflict (phone_hash) do nothing returning id`,
        [
          encryptField(account.phone),
          phoneHash,
          account.role === 'user' ? hashPassword('LocalDemoOnly123!') : null,
          account.nickname,
          account.role,
          account.expert,
        ],
      );
      await client.query(
        "insert into development_accounts(user_id,source) select id,'seed' from users where phone_hash=$1 on conflict do nothing",
        [phoneHash],
      );
      if ('username' in account) {
        await client.query(
          `insert into admin_accounts (user_id, username, password_hash, role)
           select id, $2, $3, $4 from users where phone_hash = $1 and role = 'admin'
           on conflict do nothing`,
          [phoneHash, account.username, hashPassword('LocalDemoOnly123!'), account.adminRole],
        );
      }
      const id = inserted.rows[0]?.id;
      if (!id) continue;

      await client.query('insert into wallets (user_id) values ($1)', [id]);
      await client.query('insert into user_grades (user_id) values ($1)', [id]);
      await client.query('insert into user_settings (user_id) values ($1)', [id]);

      if (account.expert) {
        const fixture = 'development-expert-document';
        await client.query(
          `insert into identity_verifications
           (user_id, real_name_enc, id_card_enc, id_card_hash, provider, biz_token, status, verified_at)
           values ($1, $2, $3, $4, 'tencent_faceid', 'dev-seed-expert', 'passed', now())`,
          [id, encryptField('测试达人'), encryptField(fixture), hashField('id-card', fixture)],
        );
        await client.query(
          `insert into user_certifications (user_id, cert_type, status) values ($1, 'real_name', 'approved')`,
          [id],
        );
      }
    }
    await client.query('commit');
    console.log('Development seed data is ready.');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    await client.end();
  }
}

void seed().catch((error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  console.error(code ? `Database seeding failed (${code}).` : 'Database seeding failed.');
  process.exitCode = 1;
});
