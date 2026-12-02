import type { Kysely, Transaction } from 'kysely';
import type { DB } from '../../common/database.generated';
import { ApiError } from '../../common/http';

export async function lockActivePeople(tx: Transaction<DB>, ...people: string[]) {
  const ids = [...new Set(people)];
  const rows = await tx
    .selectFrom('users')
    .selectAll()
    .where('id', 'in', ids)
    .orderBy('id')
    .forUpdate()
    .execute();
  if (
    rows.length !== ids.length ||
    rows.some((row) => row.status !== 'active' || row.role !== 'user')
  ) {
    throw new ApiError(40302, '当前账号不可交互');
  }
  return rows;
}

export async function ensureIdentities(db: Kysely<DB>, ...people: string[]) {
  const verified = await db
    .selectFrom('identity_verifications')
    .select('user_id')
    .distinct()
    .where('user_id', 'in', people)
    .where('status', '=', 'passed')
    .execute();
  if (verified.length !== new Set(people).size) throw new ApiError(40301, '双方需要完成实名认证');
}

export function otherPerson(viewer: string, target: string) {
  if (viewer === target) throw new ApiError(40001, '不能对自己执行此操作');
}
