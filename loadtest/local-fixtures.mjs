import { randomInt, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { Database } from '../apps/api/dist/common/database.js';
import { LedgerService } from '../apps/api/dist/common/ledger.js';
import { encryptField, hashField } from '../apps/api/dist/common/field-crypto.js';
import { secret } from '../apps/api/dist/common/env.js';

async function main() {
  const base = process.env.BASE_URL || 'http://127.0.0.1:3405';
  if (
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(base) ||
    !/^postgres(?:ql)?:\/\/[^/]+\/skill_platform_load$/.test(process.env.DATABASE_URL || '') ||
    !['test', 'development'].includes(process.env.NODE_ENV)
  ) {
    throw new Error('Use the disposable local skill_platform_load database and loopback API.');
  }
  const destination = process.argv[2];
  if (!destination) throw new Error('Pass a new fixture file path outside the repository.');
  async function call(path, data, token) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${base}/api/v1/${path}`, {
      method: path === 'me/location' ? 'PUT' : 'POST',
      headers,
      body: JSON.stringify(data),
    });
    if (!response.ok)
      throw new Error(`Fixture request ${path} failed with HTTP ${response.status}`);
    return (await response.json()).data;
  }
  async function register() {
    const phone = `199${randomInt(10_000_000, 100_000_000)}`;
    await call('auth/sms-code', { phone, scene: 'login' });
    return call('auth/login/sms', { phone, code: '123456' });
  }
  const db = new Database();
  const ledger = new LedgerService(db);
  try {
    const category = await db
      .selectFrom('skill_categories')
      .select('id')
      .where('name', '=', '摄影服务')
      .executeTakeFirstOrThrow();
    const experts = [];
    for (let index = 0; index < 2; index++) {
      const expert = await register();
      const synthetic = randomUUID();
      await db.transaction().execute(async (tx) => {
        await tx
          .updateTable('users')
          .set({ is_expert: true, city_code: '310100' })
          .where('id', '=', expert.user_id)
          .execute();
        await tx
          .insertInto('identity_verifications')
          .values({
            user_id: expert.user_id,
            provider: 'tencent_faceid',
            biz_token: synthetic,
            real_name_enc: encryptField('本地压测账号'),
            id_card_enc: encryptField(synthetic),
            id_card_hash: hashField('id-card', synthetic),
            status: 'passed',
            verified_at: new Date(),
          })
          .execute();
      });
      await call(
        'me/location',
        { lat: 31.23, lng: 121.47, city_code: '310100' },
        expert.access_token,
      );
      experts.push(expert);
    }
    const skill = await db
      .insertInto('skills')
      .values({
        user_id: experts[0].user_id,
        category_id: category.id,
        title: '本地压测技能',
        description: '合成测试数据',
        price: 2000,
        price_unit: 'hour',
        service_modes: ['online'],
        status: 'online',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const buyers = [];
    for (let index = 0; index < Number(process.env.BUYERS || 3); index++) {
      const buyer = await register();
      await db.transaction().execute((tx) =>
        ledger.post(tx, {
          userId: buyer.user_id,
          account: 'balance',
          change: 500000n,
          purpose: 'admin_adjust',
          bizType: 'load_fixture',
          bizId: buyer.user_id,
        }),
      );
      buyers.push(buyer.access_token);
    }
    writeFileSync(
      destination,
      JSON.stringify({
        skillId: skill.id,
        categoryId: category.id,
        buyers,
        experts: experts.map((expert) => expert.access_token),
        webhookKey: secret('MOCK_PAYMENT_WEBHOOK_SECRET').toString('base64'),
      }),
      { flag: 'wx', mode: 0o600 },
    );
  } finally {
    await db.destroy();
  }
}
void main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
