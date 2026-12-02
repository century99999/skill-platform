import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { DB } from './database.generated';
import { ApiError } from './http';

export async function allowInteraction(db: Kysely<DB>, left: string, right: string) {
  const block = await db
    .selectFrom('blocks')
    .select('blocker_id')
    .where((eb) =>
      eb.or([
        eb.and([eb('blocker_id', '=', left), eb('blocked_id', '=', right)]),
        eb.and([eb('blocker_id', '=', right), eb('blocked_id', '=', left)]),
      ]),
    )
    .executeTakeFirst();
  if (block) throw new ApiError(40302, '当前用户关系不允许此操作');
}

export function withoutBlocks(viewer: string | undefined, target: RawBuilder<unknown>) {
  if (!viewer) return sql<boolean>`true`;
  return sql<boolean>`not exists (
    select 1 from blocks block
    where (block.blocker_id = ${viewer} and block.blocked_id = ${target})
       or (block.blocked_id = ${viewer} and block.blocker_id = ${target})
  )`;
}
