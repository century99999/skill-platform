import type { Kysely } from 'kysely';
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
