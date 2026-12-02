import { Injectable } from '@nestjs/common';
import { sql, type RawBuilder } from 'kysely';
import { Database } from '../../common/database';
import { makePage, readCursor } from '../../common/pagination';
import { withoutBlocks } from '../../common/relationships';
import type { PageDto } from '../home/home.dto';

const card = sql`u.id::text as id, u.nickname, u.avatar_url, u.is_expert`;
const active = sql`u.status = 'active' and u.role = 'user'`;

@Injectable()
export class SocialLists {
  constructor(private readonly db: Database) {}

  follows(user: string, mode: 'following' | 'followers', page: PageDto) {
    const [owner, target] =
      mode === 'following'
        ? ['f.follower_id', 'f.followee_id']
        : ['f.followee_id', 'f.follower_id'];
    return this.read(
      user,
      mode,
      page,
      sql`
      select ${card}, f.created_at as followed_at, u.id as sort_key
      from follows f join users u on u.id = ${sql.ref(target)}
      where ${sql.ref(owner)} = ${user} and ${active} and ${withoutBlocks(user, sql.ref('u.id'))}
    `,
    );
  }

  blocks(user: string, page: PageDto) {
    return this.read(
      user,
      'blocks',
      page,
      sql`
      select ${card}, b.created_at as blocked_at, u.id as sort_key
      from blocks b join users u on u.id = b.blocked_id where b.blocker_id = ${user}
    `,
    );
  }

  visitors(user: string, page: PageDto) {
    return this.read(
      user,
      'visitors',
      page,
      sql`
      select ${card}, p.visited_at, p.id as sort_key
      from (select distinct on (visitor_id) id, visitor_id, visited_at from profile_visits
            where owner_id = ${user} order by visitor_id, id desc) p
      join users u on u.id = p.visitor_id
      where ${active} and ${withoutBlocks(user, sql.ref('u.id'))}
    `,
    );
  }

  likes(user: string, page: PageDto) {
    return this.read(
      user,
      'likes',
      page,
      sql`
      select v.id::text as id, v.user_id, v.cover_url, v.play_url, v.caption, l.created_at as liked_at, v.id as sort_key
      from video_likes l join videos v on v.id = l.video_id join users u on u.id = v.user_id
      where l.user_id = ${user} and v.audit_status = 'approved' and not v.is_deleted and ${active}
      and (v.user_id = ${user} or v.visibility = 'public' or (
        v.visibility = 'followers' and exists (select 1 from follows f where f.follower_id = ${user} and f.followee_id = v.user_id)))
      and ${withoutBlocks(user, sql.ref('v.user_id'))}
    `,
    );
  }

  likedBy(user: string, page: PageDto) {
    return this.read(
      user,
      'liked-by',
      page,
      sql`
      select ${card}, u.id as sort_key from users u
      where u.id <> ${user} and ${active} and ${withoutBlocks(user, sql.ref('u.id'))}
      and exists (select 1 from video_likes l join videos v on v.id = l.video_id
                  where l.user_id = u.id and v.user_id = ${user} and v.audit_status = 'approved' and not v.is_deleted
                  and (v.visibility = 'public' or (v.visibility = 'followers' and exists (
                    select 1 from follows f where f.follower_id = u.id and f.followee_id = ${user}))))
    `,
    );
  }

  private async read(user: string, name: string, page: PageDto, select: RawBuilder<unknown>) {
    const scope = `social:${user}:${name}`;
    const cursor = readCursor(page.cursor, scope);
    const limit = page.limit ?? 20;
    const tail = cursor ? sql`where p.sort_key < ${cursor.sort_key}` : sql``;
    const { rows } = await sql<{ id: string; sort_key: string }>`
      select p.* from (${select}) p ${tail} order by p.sort_key desc limit ${limit + 1}
    `.execute(this.db);
    return makePage(rows, limit, scope);
  }
}
