import { randomInt } from 'node:crypto';
import { Client } from 'pg';
import { requiredEnv } from '../src/common/env';

// Run after local mobile acceptance tests, never from a migration or the normal seed.
const surnames = [...'林周陈许江沈吴程谢唐叶陆夏韩罗苏温姜宋顾潘徐张李王高方蒋舒姚白卢'];
const given =
  '知夏 佳宁 雨桐 瑶 欣然 妍 乔安 韵 清禾 晓岚 怡宁 思雨 可心 慧 星月 若彤 晴 子涵 芷兰 伊然 薇 小满 诗琪 允菲 若溪 初宁 嘉欣 雯 一诺 文静 梦琪 玥'.split(
    ' ',
  );
const lessons = [
  ['手机人像摄影', '一起看你的样片，练习对焦、构图和自然光下的拍摄角度。'],
  ['旅拍构图指导', '从旅行照片里选取三个场景，练习取景、留白和人物位置。'],
  ['日系调色入门', '用一张原片演示白平衡、曲线和肤色调整，保留自然光感。'],
  ['夜景摄影技巧', '学习控制曝光、稳定画面，拍出清晰的城市灯光与夜色。'],
  ['美食静物摄影', '用餐桌上的小物件练习布景、侧光和俯拍。'],
  ['相机入门陪练', '结合你的相机，练习光圈、快门和感光度的搭配。'],
  ['胶片色彩练习', '从参考照片出发，练习还原胶片的色彩与颗粒质感。'],
  ['街头摄影点评', '逐张分析街拍作品，聊聊光影、线条与抓拍时机。'],
  ['人像修图指导', '示范如何修正肤色和局部光影，保留真实的皮肤纹理。'],
  ['宠物摄影技巧', '练习低角度构图、连续对焦，以及捕捉宠物自然的表情。'],
  ['风光摄影入门', '学习选择合适的拍摄时段，利用前景和光线表现空间。'],
];

function shuffled<T>(values: T[]) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

async function main() {
  const connectionString = requiredEnv('DATABASE_URL');
  const url = new URL(connectionString);
  if (
    process.env.NODE_ENV !== 'development' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.search ||
    url.pathname !== '/skill_platform'
  ) {
    throw new Error('Only the local skill_platform development database is supported.');
  }
  const apply = process.argv.includes('--apply');
  const tourIds = process.argv.slice(2).filter((arg) => /^\d+$/.test(arg));
  const db = new Client({ connectionString, connectionTimeoutMillis: 3000 });
  await db.connect();
  try {
    await db.query('begin');
    await db.query('select pg_advisory_xact_lock(12039301)');
    const { rows } = await db.query<{ id: string; nickname: string }>(
      `
      select id, nickname from users where role = 'user' and status = 'active'
        and avatar_url is null and (
          nickname ~ '^(模拟器(达人|买家) [0-9]{6}|移动端验收(达人|买家))$'
          or (id = any($1::bigint[]) and nickname in ('小满','本地体验'))
        ) order by is_expert desc, id desc for update`,
      [tourIds],
    );
    const used = await db.query<{ avatar_url: string; nickname: string }>(`
      select avatar_url, nickname from users where avatar_url like 'asset://demo-avatar/%'`);
    const taken = new Set(used.rows.map((row) => row.avatar_url));
    const names = new Set(used.rows.map((row) => row.nickname));
    const portraits = shuffled(
      Array.from({ length: 32 }, (_, i) => 'asset://demo-avatar/' + i).filter(
        (url) => !taken.has(url),
      ),
    );
    const first = shuffled(surnames);
    const last = shuffled(given);
    if (rows.length > portraits.length)
      throw new Error('Not enough distinct portraits for this batch.');
    let skills = 0;
    for (const row of rows) {
      const family = first.pop()!;
      const personal = last.pop()!;
      const nickname = names.has(family + personal)
        ? family + given.find((n) => !names.has(family + n))
        : family + personal;
      names.add(nickname);
      const avatar = portraits.pop()!;
      await db.query(
        "insert into development_accounts(user_id,source) values($1,'demo') on conflict do nothing",
        [row.id],
      );
      await db.query('update users set nickname=$1, avatar_url=$2, updated_at=now() where id=$3', [
        nickname,
        avatar,
        row.id,
      ]);
      const [title, description] = lessons[skills % lessons.length];
      const changed = await db.query(
        `
        update skills set title=$1, description=$2, updated_at=now()
        where user_id=$3 and deleted_at is null and category_id in
          (select id from skill_categories where name='摄影服务')
          and ((title ~ '^模拟器验收 [0-9]{6}$' and description='本地模拟订单验收')
            or (title='M8 移动端开发验收' and description='本地模拟交易验收技能'))`,
        [title, description, row.id],
      );
      skills += changed.rowCount ?? 0;
      if (changed.rowCount) console.log(nickname, title, avatar);
    }
    await db.query(apply ? 'commit' : 'rollback');
    console.log(apply ? 'Applied' : 'Preview only', rows.length, 'profiles,', skills, 'skills');
  } catch (error) {
    await db.query('rollback');
    throw error;
  } finally {
    await db.end();
  }
}
void main();
