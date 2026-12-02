import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../../common/database';
import { ApiError } from '../../common/http';
import { centsForResponse } from '../../common/money';
import { allowInteraction } from '../../common/relationships';
import { ContentAudit } from '../../providers/content-audit.provider';
import { lockActivePeople, otherPerson } from './user-access';
import type { ProfilePatchDto, ReportDto, SettingsDto } from './user.dto';

const defaults: Required<SettingsDto> = {
  notify_order: true,
  notify_message: true,
  notify_interaction: true,
  notify_marketing: false,
  hide_from_nearby: false,
  hide_visit_trace: false,
  allow_stranger_msg: true,
  record_profile_visits: true,
};

@Injectable()
export class UserService {
  constructor(
    private readonly db: Database,
    private readonly content: ContentAudit,
  ) {}

  async profile(viewer: string | undefined, target: string) {
    if (viewer && viewer !== target) await allowInteraction(this.db, viewer, target);
    const profile = await this.db
      .selectFrom('users')
      .select(['id', 'nickname', 'avatar_url', 'gender', 'bio', 'city_code', 'is_expert'])
      .where('id', '=', target)
      .where('status', '=', 'active')
      .where('role', '=', 'user')
      .executeTakeFirst();
    if (!profile) throw new ApiError(40001, '用户不存在');
    const follows = await this.db
      .selectFrom('follows')
      .select('follower_id')
      .where('follower_id', '=', viewer ?? '0')
      .where('followee_id', '=', target)
      .executeTakeFirst();
    let videos = this.db
      .selectFrom('videos')
      .select(['id', 'caption', 'cover_url', 'play_url', 'visibility'])
      .where('user_id', '=', target)
      .where('audit_status', '=', 'approved')
      .where('is_deleted', '=', false);
    if (viewer !== target)
      videos = videos.where('visibility', 'in', follows ? ['public', 'followers'] : ['public']);
    const [certifications, verified, skills, visibleVideos, rating] = await Promise.all([
      this.db
        .selectFrom('user_certifications')
        .select(['cert_type', 'title'])
        .where('user_id', '=', target)
        .where('status', '=', 'approved')
        .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', new Date())]))
        .execute(),
      this.db
        .selectFrom('identity_verifications')
        .select('id')
        .where('user_id', '=', target)
        .where('status', '=', 'passed')
        .executeTakeFirst(),
      this.db
        .selectFrom('skills as s')
        .innerJoin('skill_categories as c', 'c.id', 's.category_id')
        .select([
          's.id',
          's.title',
          's.price',
          's.price_unit',
          's.service_modes',
          's.is_recommended',
        ])
        .where('s.user_id', '=', target)
        .where('s.status', '=', 'online')
        .where('s.deleted_at', 'is', null)
        .where('c.is_enabled', '=', true)
        .orderBy('s.is_recommended', 'desc')
        .orderBy('s.id', 'desc')
        .limit(20)
        .execute(),
      videos.orderBy('id', 'desc').limit(12).execute(),
      sql<{ rating_avg: number; rating_count: number }>`
        select coalesce(round(avg(rating), 2), 0)::float8 as rating_avg, count(*)::int as rating_count
        from reviews where expert_id = ${target}
      `.execute(this.db),
    ]);
    return {
      ...profile,
      followed: Boolean(follows),
      is_verified: Boolean(verified),
      certifications,
      skills: skills.map((row) => ({ ...row, price: centsForResponse(row.price) })),
      videos: visibleVideos,
      ...rating.rows[0],
    };
  }

  async updateProfile(user: string, dto: ProfilePatchDto) {
    if (dto.nickname?.trim() === '') throw new ApiError(40001, '昵称不能为空');
    const fields = [
      { type: 'nickname', source: dto.nickname?.trim(), content: 'text', field: 'nickname' },
      { type: 'avatar', source: dto.avatar_url, content: 'image', field: 'avatar_url' },
      { type: 'bio', source: dto.bio?.trim() ?? dto.bio, content: 'text', field: 'bio' },
    ] as const;
    const submitted = fields.filter((field) => field.source !== undefined);
    if (!submitted.length) throw new ApiError(40001, '请提供需要修改的资料');
    const checked = await Promise.all(
      submitted.map(async (field) => ({
        ...field,
        result: field.source ? await this.content.audit(field.content, field.source) : 'pass',
      })),
    );
    const rejected = checked.some((field) => field.result === 'block');
    await this.db.transaction().execute(async (tx) => {
      await lockActivePeople(tx, user);
      for (const field of checked) {
        if (!rejected) {
          await tx
            .updateTable('content_audits')
            .set({ superseded_at: new Date() })
            .where('biz_type', '=', field.type)
            .where('biz_id', '=', user)
            .where('machine_result', '=', 'review')
            .where('manual_result', 'is', null)
            .where('superseded_at', 'is', null)
            .execute();
        }
        await tx
          .insertInto('content_audits')
          .values({
            biz_type: field.type,
            biz_id: user,
            content_type: field.content,
            content_ref: field.source ?? '',
            machine_result: field.result,
            ...(rejected && field.result === 'review' ? { superseded_at: new Date() } : {}),
          })
          .execute();
      }
      if (!rejected) {
        const ready = Object.fromEntries(
          checked
            .filter((field) => field.result === 'pass')
            .map((field) => [field.field, field.source]),
        );
        if (Object.keys(ready).length)
          await tx
            .updateTable('users')
            .set({ ...ready, updated_at: new Date() })
            .where('id', '=', user)
            .execute();
      }
    });
    if (rejected) throw new ApiError(46002, '资料未通过内容审核');
    return {
      pending_fields: checked
        .filter((field) => field.result === 'review')
        .map((field) => field.field),
    };
  }

  follow(user: string, target: string, add: boolean) {
    otherPerson(user, target);
    return this.db.transaction().execute(async (tx) => {
      if (add) {
        await lockActivePeople(tx, user, target);
        await allowInteraction(tx, user, target);
        await tx
          .insertInto('follows')
          .values({ follower_id: user, followee_id: target })
          .onConflict((c) => c.columns(['follower_id', 'followee_id']).doNothing())
          .execute();
      } else {
        await tx
          .deleteFrom('follows')
          .where('follower_id', '=', user)
          .where('followee_id', '=', target)
          .execute();
      }
      return { following: add };
    });
  }

  block(user: string, target: string, add: boolean) {
    otherPerson(user, target);
    return this.db.transaction().execute(async (tx) => {
      if (add) {
        await lockActivePeople(tx, user, target);
        await tx
          .insertInto('blocks')
          .values({ blocker_id: user, blocked_id: target })
          .onConflict((c) => c.columns(['blocker_id', 'blocked_id']).doNothing())
          .execute();
        await tx
          .deleteFrom('follows')
          .where((eb) =>
            eb.or([
              eb.and([eb('follower_id', '=', user), eb('followee_id', '=', target)]),
              eb.and([eb('follower_id', '=', target), eb('followee_id', '=', user)]),
            ]),
          )
          .execute();
      } else {
        await tx
          .deleteFrom('blocks')
          .where('blocker_id', '=', user)
          .where('blocked_id', '=', target)
          .execute();
      }
      return { blocked: add };
    });
  }

  reasons() {
    return this.db.selectFrom('report_reasons').selectAll().orderBy('sort').orderBy('id').execute();
  }

  async report(user: string, input: ReportDto) {
    const target = input.target_type;
    if (target === 'user') otherPerson(user, input.target_id);
    const tables = {
      user: 'users',
      skill: 'skills',
      demand: 'demands',
      video: 'videos',
      comment: 'video_comments',
    } as const;
    if (BigInt(input.target_id) > 9223372036854775807n) throw new ApiError(40001, '举报目标不存在');
    if (target !== 'message') {
      const exists = await this.db
        .selectFrom(tables[target])
        .select('id')
        .where('id', '=', input.target_id)
        .executeTakeFirst();
      if (!exists) throw new ApiError(40001, '举报目标不存在');
    }
    const reason = await this.db
      .selectFrom('report_reasons')
      .select('id')
      .where('id', '=', input.reason_id)
      .executeTakeFirst();
    if (!reason) throw new ApiError(40001, '举报原因不存在');
    const result = await this.db
      .insertInto('reports')
      .values({
        reporter_id: user,
        target_type: target,
        target_id: input.target_id,
        reason_id: input.reason_id,
        content: input.content?.trim(),
        images: input.images ?? [],
      })
      .returning(['id', 'status'])
      .executeTakeFirstOrThrow();
    return result;
  }

  async visit(user: string, target: string) {
    if (user === target) return { recorded: false };
    return this.db.transaction().execute(async (tx) => {
      await lockActivePeople(tx, user, target);
      await allowInteraction(tx, user, target);
      const settings = await tx
        .selectFrom('user_settings')
        .select(['user_id', 'hide_visit_trace', 'record_profile_visits'])
        .where('user_id', 'in', [user, target])
        .execute();
      if (
        settings.some(
          (row) =>
            (row.user_id === user && row.hide_visit_trace) ||
            (row.user_id === target && !row.record_profile_visits),
        )
      )
        return { recorded: false };
      await tx
        .insertInto('profile_visits')
        .values({ visitor_id: user, owner_id: target })
        .execute();
      return { recorded: true };
    });
  }

  async settings(user: string) {
    const row = await this.db
      .selectFrom('user_settings')
      .select(Object.keys(defaults) as (keyof SettingsDto)[])
      .where('user_id', '=', user)
      .executeTakeFirst();
    return row ?? defaults;
  }

  async updateSettings(user: string, dto: SettingsDto) {
    const values = Object.fromEntries(
      Object.entries(dto).filter(([, value]) => typeof value === 'boolean'),
    );
    if (!Object.keys(values).length) return this.settings(user);
    const updated = await this.db
      .insertInto('user_settings')
      .values({ user_id: user, ...values })
      .onConflict((c) => c.column('user_id').doUpdateSet({ ...values, updated_at: new Date() }))
      .returning(Object.keys(defaults) as (keyof SettingsDto)[])
      .executeTakeFirstOrThrow();
    return updated;
  }
}
