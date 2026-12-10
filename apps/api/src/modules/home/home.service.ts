import { Injectable } from '@nestjs/common';
import { sql, type RawBuilder } from 'kysely';
import { Database } from '../../common/database';
import { hashField } from '../../common/field-crypto';
import { ApiError } from '../../common/http';
import { withoutBlocks } from '../../common/relationships';
import { makePage, readCursor } from '../../common/pagination';
import { MapDistance } from '../../providers/map.provider';
import { ConfigService } from '../config/config.service';
import { centsForResponse } from '../../common/money';
import { point, readCoordinates, type Coordinates } from './geo';
import type {
  BrowseSkillsDto,
  LocationDto,
  NearbySkillsDto,
  NearbyUsersDto,
  PageDto,
  SearchDto,
  ServiceMode,
} from './home.dto';
import { recommendationScore } from './recommendation';

type Expert = {
  id: string;
  nickname: string;
  avatar_url: string | null;
  gender: number;
  city_code: string | null;
};
type Ranked = { id: string; sort_key: number | string };
type Category = {
  id: number;
  parent_id: number | null;
  name: string;
  icon_url: string | null;
  sort: number;
  allow_onsite: boolean;
  need_qualification: boolean;
};
type CategoryNode = Category & { children: CategoryNode[] };
type SkillResult = Ranked & {
  title: string;
  description: string;
  category_id: number;
  category_name: string;
  price: string;
  price_unit: string;
  service_modes: ServiceMode[];
  service_radius_km: number | null;
  rating_avg: number;
  rating_count: number;
  order_count: number;
  allow_onsite: boolean;
  is_recommended: boolean;
  distance_m: number | null;
  expert: Expert;
};
type UserResult = Ranked &
  Expert & { is_expert: boolean; level: number; distance_m: number | null };
type DemandResult = Ranked & {
  theme: string;
  description: string | null;
  category_id: number;
  budget: string;
  service_mode: string;
  meeting_time: Date;
  is_anonymous: boolean;
};
type SkillFilters = {
  query: BrowseSkillsDto;
  viewer?: string;
  coords?: Coordinates;
  text?: string;
  radius?: number;
  id?: string;
};

function matchesText(column: RawBuilder<unknown>, q: string) {
  const escaped = q.replace(/[\\%_]/g, '\\$&');
  return sql<boolean>`(${column} ilike ${`%${escaped}%`} or ${column} % ${q})`;
}

function matchesCategory(categoryId: number) {
  return sql<boolean>`s.category_id in (
    with recursive branch(id) as (
      select id from skill_categories where id = ${categoryId} and is_enabled
      union
      select child.id from skill_categories child join branch parent on child.parent_id = parent.id
      where child.is_enabled
    )
    select id from branch
  )`;
}

@Injectable()
export class HomeService {
  private feedCategoryCache?: { expiresAt: number; value: Promise<CategoryNode[]> };
  private readonly feedBannerCache = new Map<
    string,
    { expiresAt: number; value: ReturnType<ConfigService['banners']> }
  >();
  private readonly publicFeedCache = new Map<
    string,
    { expiresAt: number; value: Promise<unknown> }
  >();
  private readonly inflightReads = new Map<string, Promise<unknown>>();

  constructor(
    private readonly db: Database,
    private readonly config: ConfigService,
    private readonly map: MapDistance,
  ) {}

  async feed(cityCode?: string, viewer?: string) {
    if (!viewer) {
      return this.cached(this.publicFeedCache, `feed:${cityCode ?? ''}`, 5_000, () =>
        this.loadFeed(cityCode),
      );
    }
    return this.loadFeed(cityCode, viewer);
  }

  private async loadFeed(cityCode?: string, viewer?: string) {
    const [banners, categories, skills] = await Promise.all([
      this.feedBanners(cityCode),
      this.feedCategories(),
      this.skills({ city_code: cityCode, limit: 20 }, viewer),
    ]);
    const expertIds = new Set<string>();
    const experts: Expert[] = [];
    for (const skill of skills.items) {
      if (!expertIds.has(skill.expert.id)) {
        expertIds.add(skill.expert.id);
        experts.push(skill.expert);
      }
    }
    return {
      banners,
      categories,
      recommended_skills: skills.items.slice(0, 10),
      recommended_experts: experts.slice(0, 10),
    };
  }

  private cached<T>(
    store: Map<string, { expiresAt: number; value: Promise<unknown> }>,
    key: string,
    ttlMs: number,
    load: () => Promise<T>,
  ): Promise<T> {
    const now = Date.now();
    const existing = store.get(key);
    if (existing && existing.expiresAt > now) return existing.value as Promise<T>;
    if (store.size >= 200) store.clear();
    const value = load().catch((error: unknown) => {
      if (store.get(key)?.value === value) store.delete(key);
      throw error;
    });
    store.set(key, { value, expiresAt: now + ttlMs });
    return value;
  }

  private coalesce<T>(key: string, load: () => Promise<T>): Promise<T> {
    const existing = this.inflightReads.get(key);
    if (existing) return existing as Promise<T>;
    const pending = load().finally(() => {
      if (this.inflightReads.get(key) === pending) this.inflightReads.delete(key);
    });
    this.inflightReads.set(key, pending);
    return pending;
  }

  private feedBanners(cityCode?: string) {
    const key = cityCode ?? '';
    const now = Date.now();
    const cached = this.feedBannerCache.get(key);
    if (cached && cached.expiresAt > now) return cached.value;
    if (this.feedBannerCache.size >= 200) this.feedBannerCache.clear();
    const value = this.config
      .banners({ position: 'home_top', city_code: cityCode })
      .catch((error: unknown) => {
        if (this.feedBannerCache.get(key)?.value === value) this.feedBannerCache.delete(key);
        throw error;
      });
    this.feedBannerCache.set(key, { value, expiresAt: now + 5_000 });
    return value;
  }

  private feedCategories() {
    if (this.feedCategoryCache && this.feedCategoryCache.expiresAt > Date.now()) {
      return this.feedCategoryCache.value;
    }
    const value = this.categories().catch((error: unknown) => {
      if (this.feedCategoryCache?.value === value) this.feedCategoryCache = undefined;
      throw error;
    });
    this.feedCategoryCache = { value, expiresAt: Date.now() + 5_000 };
    return value;
  }

  async categories() {
    const rows = await this.db
      .selectFrom('skill_categories')
      .select(['id', 'parent_id', 'name', 'icon_url', 'sort', 'allow_onsite', 'need_qualification'])
      .where('is_enabled', '=', true)
      .orderBy('sort')
      .orderBy('id')
      .execute();
    const nodes = new Map<number, CategoryNode>(
      rows.map((row) => [row.id, { ...row, children: [] }]),
    );
    const roots: CategoryNode[] = [];
    for (const node of nodes.values()) {
      if (node.parent_id === null) roots.push(node);
      else nodes.get(node.parent_id)?.children.push(node);
    }
    return roots;
  }

  async skills(query: BrowseSkillsDto, viewer?: string, radius?: number, text?: string) {
    const coords = readCoordinates(query) ?? (viewer ? await this.location(viewer) : undefined);
    const mode = query.sort ?? (radius ? 'distance' : 'recommend');
    if ((mode === 'distance' || radius) && !coords)
      throw new ApiError(40001, '请提供位置或先上报位置');
    const scope = this.scope('skills', [
      viewer,
      mode,
      query.category_id,
      query.gender,
      query.service_mode,
      query.city_code,
      coords,
      radius,
      text,
    ]);
    const source = this.skillSource({
      query: { ...query, sort: mode },
      viewer,
      coords,
      radius,
      text,
    });
    const page = await this.ranked<SkillResult>(
      source,
      query,
      scope,
      ['distance', 'price'].includes(mode) ? 'asc' : 'desc',
    );
    return {
      ...page,
      items: page.items.map((row) => ({ ...row, price: centsForResponse(row.price) })),
    };
  }

  async nearbySkills(query: NearbySkillsDto, viewer?: string) {
    if (!viewer) {
      const key = `nearby:${JSON.stringify([
        query.lat,
        query.lng,
        query.radius_km ?? 10,
        query.city_code,
        query.category_id,
        query.gender,
        query.service_mode,
        query.cursor,
        query.limit,
      ])}`;
      return this.coalesce(key, () =>
        this.skills({ ...query, sort: 'distance' }, undefined, query.radius_km ?? 10),
      );
    }
    return this.skills({ ...query, sort: 'distance' }, viewer, query.radius_km ?? 10);
  }

  async nearbyUsers(query: NearbyUsersDto, viewer?: string) {
    const coords = readCoordinates(query) ?? (viewer ? await this.location(viewer) : undefined);
    if (!coords) throw new ApiError(40001, '请提供位置或先上报位置');
    const radius = query.radius_km ?? 10;
    const distance = sql<number>`round(ST_Distance(l.location, ${point(coords)}))::int`;
    const filters = [
      sql<boolean>`u.status = 'active'`,
      sql<boolean>`u.role = 'user'`,
      sql<boolean>`not coalesce(settings.hide_from_nearby, false)`,
      sql<boolean>`ST_DWithin(l.location, ${point(coords)}, ${radius * 1000})`,
      withoutBlocks(viewer, sql.ref('u.id')),
    ];
    if (viewer) filters.push(sql`u.id != ${viewer}`);
    if (query.gender !== undefined) filters.push(sql`u.gender = ${query.gender}`);
    if (query.level !== undefined) filters.push(sql`coalesce(ug.level, 0) = ${query.level}`);
    if (query.city_code) filters.push(sql`u.city_code = ${query.city_code}`);

    const source = sql`
      select u.id::text as id, u.nickname, u.avatar_url, u.city_code, u.gender,
             u.is_expert, coalesce(ug.level, 0)::int as level,
             case when l.hide_distance then null else ${distance} end as distance_m,
             ${distance} as sort_key
      from user_locations l
      join users u on u.id = l.user_id
      left join user_settings settings on settings.user_id = u.id
      left join user_grades ug on ug.user_id = u.id
      where ${sql.join(filters, sql` and `)}
    `;
    const scope = this.scope('nearby-users', [
      viewer,
      coords,
      radius,
      query.gender,
      query.level,
      query.city_code,
    ]);
    return this.ranked<UserResult>(source, query, scope, 'asc');
  }

  async skill(id: string, query: { lat?: number; lng?: number }, viewer?: string) {
    if (!viewer) {
      const key = `skill:${id}:${query.lat ?? ''}:${query.lng ?? ''}`;
      return this.coalesce(key, () => this.loadSkill(id, query));
    }
    return this.loadSkill(id, query, viewer);
  }

  private async loadSkill(id: string, query: { lat?: number; lng?: number }, viewer?: string) {
    if (viewer) {
      const permitted = await sql<{ permitted: boolean }>`
        select ${withoutBlocks(viewer, sql.ref('s.user_id'))} as permitted from skills s
        where s.id = ${id} and s.deleted_at is null
      `.execute(this.db);
      if (permitted.rows[0]?.permitted === false) throw new ApiError(40302, '无权查看该技能');
    }
    const coords = readCoordinates(query) ?? (viewer ? await this.location(viewer) : undefined);
    const source = this.skillSource({ query: {}, viewer, coords, id });
    const [recordResult, media] = await Promise.all([
      sql<SkillResult>`${source}`.execute(this.db),
      this.db
        .selectFrom('skill_media')
        .select(['id', 'media_type', 'url', 'sort'])
        .where('skill_id', '=', id)
        .orderBy('sort')
        .orderBy('id')
        .execute(),
    ]);
    const record = recordResult.rows[0];
    if (!record) throw new ApiError(40001, '技能不存在或当前不可查看');
    const { sort_key: _, ...skill } = record;
    void _;

    const canVisit = skill.allow_onsite && skill.service_modes.includes('onsite');
    let tripFee: number | string | null = null;
    if (canVisit && coords) {
      const owner = await this.location(skill.expert.id);
      if (owner && !owner.hide_distance) {
        const feeRate = await this.db
          .selectFrom('app_configs')
          .select('value')
          .where('key', '=', 'trip_fee_per_km')
          .executeTakeFirst();
        if (
          typeof feeRate?.value === 'number' &&
          Number.isSafeInteger(feeRate.value) &&
          feeRate.value >= 0
        ) {
          const { meters } = await this.map.provider.getDrivingMeters(coords, owner);
          tripFee = centsForResponse(
            ((BigInt(meters) * 2n * BigInt(feeRate.value)) / 1000n).toString(),
          );
        }
      }
    }
    return {
      ...skill,
      price: centsForResponse(skill.price),
      media,
      can_visit: canVisit,
      estimated_trip_fee: tripFee,
      review_summary: { rating_avg: skill.rating_avg, rating_count: skill.rating_count },
    };
  }

  async hotCities() {
    return (await this.config.cities()).filter((city) => city.is_hot && city.is_open);
  }

  async saveLocation(userId: string, body: LocationDto) {
    return this.db.transaction().execute(async (tx) => {
      const user = await tx
        .selectFrom('users')
        .select('status')
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (user?.status !== 'active') throw new ApiError(40901, '当前账号无法上报位置');
      const city = await tx
        .selectFrom('cities')
        .select('code')
        .where('code', '=', body.city_code)
        .executeTakeFirst();
      if (!city) throw new ApiError(40001, '城市不可用');

      const saved = await tx
        .insertInto('user_locations')
        .values({
          user_id: userId,
          city_code: body.city_code,
          location: point(body),
        })
        .onConflict((conflict) =>
          conflict
            .column('user_id')
            .doUpdateSet({
              city_code: body.city_code,
              location: point(body),
              updated_at: new Date(),
            })
            .where('user_locations.updated_at', '<=', sql<Date>`now() - interval '10 minutes'`),
        )
        .returning('updated_at')
        .executeTakeFirst();
      if (!saved) throw new ApiError(42901, '位置上报过于频繁');
      await tx
        .updateTable('users')
        .set({ city_code: body.city_code, updated_at: saved.updated_at })
        .where('id', '=', userId)
        .execute();
      return { city_code: body.city_code, updated_at: saved.updated_at };
    });
  }

  async search(query: SearchDto, viewer?: string) {
    const q = query.q.trim();
    if (!q) throw new ApiError(40001, '搜索词不能为空');
    if (query.type === 'skill') return this.skills(query, viewer, undefined, q);

    const scope = this.scope(`search:${query.type}`, [viewer, q]);
    if (query.type === 'user') {
      const source = sql`
        select u.id::text as id, u.nickname, u.avatar_url, u.gender, u.city_code, u.is_expert,
               coalesce(ug.level, 0)::int as level, null as distance_m,
               similarity(u.nickname, ${q})::float8 as sort_key
        from users u left join user_grades ug on ug.user_id = u.id
        where u.status = 'active' and u.role = 'user'
          and ${matchesText(sql.ref('u.nickname'), q)} and ${withoutBlocks(viewer, sql.ref('u.id'))}
      `;
      return this.ranked<UserResult>(source, query, scope, 'desc');
    }

    const source = sql`
      select d.id::text as id, d.theme, d.description, d.category_id, d.budget::text,
             d.service_mode, d.meeting_time, d.is_anonymous, similarity(d.theme, ${q})::float8 as sort_key
      from demands d join users u on u.id = d.publisher_id
      where d.status = 'open' and d.expires_at > now() and u.status = 'active'
        and ${matchesText(sql.ref('d.theme'), q)} and ${withoutBlocks(viewer, sql.ref('d.publisher_id'))}
    `;
    const page = await this.ranked<DemandResult>(source, query, scope, 'desc');
    return {
      ...page,
      items: page.items.map((row) => ({ ...row, budget: centsForResponse(row.budget) })),
    };
  }

  private skillSource(input: SkillFilters) {
    const { query, viewer, coords, radius, text, id } = input;
    const distance = coords
      ? sql<number | null>`round(ST_Distance(l.location, ${point(coords)}))::int`
      : sql<number | null>`null::int`;
    const relevance = text
      ? sql<number>`greatest(0.1, similarity(s.title, ${text}))`
      : sql<number>`1.0`;
    const sorting = {
      distance: sql`coalesce(${distance}, 999999999)`,
      price: sql`s.price`,
      rating: sql`s.rating_avg`,
      recommend: recommendationScore(relevance, distance),
    };
    const filters = [
      sql<boolean>`s.status = 'online' and s.deleted_at is null`,
      sql<boolean>`u.status = 'active' and u.role = 'user'`,
      sql<boolean>`c.is_enabled`,
      withoutBlocks(viewer, sql.ref('u.id')),
    ];
    if (id) filters.push(sql`s.id = ${id}`);
    if (query.city_code) filters.push(sql`u.city_code = ${query.city_code}`);
    if (query.gender !== undefined) filters.push(sql`u.gender = ${query.gender}`);
    if (query.category_id !== undefined) filters.push(matchesCategory(query.category_id));
    if (query.service_mode) filters.push(sql`${query.service_mode} = any(s.service_modes)`);
    if (coords && radius) {
      filters.push(sql`ST_DWithin(l.location, ${point(coords)}, ${radius * 1000})`);
      filters.push(sql`not coalesce(settings.hide_from_nearby, false)`);
      if (viewer) filters.push(sql`u.id != ${viewer}`);
    }
    if (text) filters.push(matchesText(sql.ref('s.title'), text));

    return sql`
      select s.id::text as id, s.title, s.description, s.category_id, c.name as category_name,
             s.price::text, s.price_unit, s.service_modes, s.service_radius_km,
             s.rating_avg::float8, s.rating_count, s.order_count, s.is_recommended, c.allow_onsite,
             case when coalesce(l.hide_distance, false) or coalesce(settings.hide_from_nearby, false)
                  then null else ${distance} end as distance_m,
             jsonb_build_object('id', u.id::text, 'nickname', u.nickname, 'avatar_url', u.avatar_url,
                                'gender', u.gender, 'city_code', u.city_code) as expert,
             ${sorting[query.sort ?? 'recommend']} as sort_key
      from skills s join users u on u.id = s.user_id join skill_categories c on c.id = s.category_id
      left join user_locations l on l.user_id = u.id
      left join user_settings settings on settings.user_id = u.id
      left join user_grades ug on ug.user_id = u.id
      left join grade_levels g on g.level = ug.level
      where ${sql.join(filters, sql` and `)}
    `;
  }

  private async location(userId: string) {
    const row = await sql<Coordinates & { hide_distance: boolean }>`
      select ST_Y(location::geometry) as lat, ST_X(location::geometry) as lng, hide_distance
      from user_locations where user_id = ${userId}
    `.execute(this.db);
    return row.rows[0];
  }

  private scope(kind: string, values: unknown[]) {
    return hashField('paging', JSON.stringify([kind, ...values]));
  }

  private async ranked<Row extends Ranked>(
    source: RawBuilder<unknown>,
    query: PageDto,
    scope: string,
    direction: 'asc' | 'desc',
  ) {
    const limit = query.limit ?? 20;
    const focus = readCursor(query.cursor, scope);
    const op = direction === 'asc' ? sql`>` : sql`<`;
    const after = focus
      ? sql`where r.sort_key ${op} ${focus.sort_key}
       or (r.sort_key = ${focus.sort_key} and r.id::bigint < ${focus.id})`
      : sql``;
    const { rows } = await sql<Row>`
      select r.* from (${source}) r ${after}
      order by r.sort_key ${sql.raw(direction)}, r.id::bigint desc limit ${limit + 1}
    `.execute(this.db);
    return makePage(rows, limit, scope);
  }
}
