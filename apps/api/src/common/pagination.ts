import { isEntityId } from './entity-id';
import { decryptField, encryptField } from './field-crypto';
import { ApiError } from './http';

type PageKey = { id: string; sort_key: number | string };
type Cursor = PageKey & { scope: string };

export function readCursor(cursor: string | undefined, scope: string): PageKey | undefined {
  if (!cursor) return undefined;
  try {
    const value = JSON.parse(decryptField(cursor)) as Cursor;
    if (
      value.scope === scope &&
      isEntityId(value.id) &&
      ((typeof value.sort_key === 'number' && Number.isFinite(value.sort_key)) ||
        (typeof value.sort_key === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.sort_key)))
    )
      return value;
  } catch {
    // An invalid or expired cursor can be restarted from the first page.
  }
  throw new ApiError(40001, '分页游标无效');
}

export function makePage<Row extends PageKey>(rows: Row[], limit: number, scope: string) {
  const page = rows.slice(0, limit);
  const tail = page.at(-1);
  return {
    items: page.map(({ sort_key: _, ...item }) => item),
    next_cursor:
      rows.length > limit && tail
        ? encryptField(JSON.stringify({ scope, id: tail.id, sort_key: tail.sort_key }))
        : null,
  };
}
