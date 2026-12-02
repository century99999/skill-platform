import { Injectable } from '@nestjs/common';
import { sql, type Selectable, type Transaction } from 'kysely';
import { Database } from '../../common/database';
import type { DB, Skills } from '../../common/database.generated';
import { ApiError } from '../../common/http';
import { centsForResponse } from '../../common/money';
import { makePage, readCursor } from '../../common/pagination';
import { ContentAudit } from '../../providers/content-audit.provider';
import type { PageDto } from '../home/home.dto';
import type { ReviewSkillDto, SaveSkillDto } from './skill.dto';

type Skill = Selectable<Skills>;

@Injectable()
export class SkillService {
  constructor(
    private readonly db: Database,
    private readonly audit: ContentAudit,
  ) {}

  async mine(userId: string, page: PageDto) {
    const scope = `mine:skills:${userId}`;
    const cursor = readCursor(page.cursor, scope);
    const limit = page.limit ?? 20;
    let query = this.db
      .selectFrom('skills')
      .selectAll()
      .where('user_id', '=', userId)
      .where('deleted_at', 'is', null);
    if (cursor) query = query.where('id', '<', cursor.id);
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({ ...row, price: centsForResponse(row.price), sort_key: row.id })),
      limit,
      scope,
    );
  }

  async create(userId: string, body: SaveSkillDto) {
    const values = await this.prepare(body);
    return this.db.transaction().execute(async (tx) => {
      await this.lockOwner(tx, userId);
      await this.requireEligible(tx, userId, body.category_id, body.service_modes);
      const skill = await tx
        .insertInto('skills')
        .values({ ...values, user_id: userId, status: 'reviewing' })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.replaceMedia(tx, skill.id, body.media ?? []);
      await this.queueReview(tx, skill);
      return this.present(skill);
    });
  }

  async edit(userId: string, id: string, body: SaveSkillDto) {
    const values = await this.prepare(body);
    return this.db.transaction().execute(async (tx) => {
      await this.lockOwner(tx, userId);
      const previous = await this.skillForOwner(tx, id, userId);
      await this.requireEligible(tx, userId, body.category_id, body.service_modes);
      const skill = await tx
        .updateTable('skills')
        .set({
          ...values,
          status: 'reviewing',
          reject_reason: null,
          updated_at: new Date(),
        })
        .where('id', '=', previous.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      if (body.media) await this.replaceMedia(tx, id, body.media);
      await this.queueReview(tx, skill);
      return this.present(skill);
    });
  }

  async remove(userId: string, id: string) {
    return this.db.transaction().execute(async (tx) => {
      await this.lockOwner(tx, userId);
      const previous = await this.skillForOwner(tx, id, userId);
      const now = new Date();
      await tx
        .updateTable('skills')
        .set({
          deleted_at: now,
          status: 'offline',
          is_recommended: false,
          updated_at: now,
        })
        .where('id', '=', previous.id)
        .execute();
      await this.supersedePending(tx, id);
      return { id, deleted: true };
    });
  }

  async setOnline(userId: string, id: string, online: boolean) {
    return this.db.transaction().execute(async (tx) => {
      await this.lockOwner(tx, userId);
      const previous = await this.skillForOwner(tx, id, userId);
      const expected = online ? 'offline' : 'online';
      if (previous.status !== expected) throw new ApiError(40901, '当前状态不能上下架');
      if (online)
        await this.requireEligible(tx, userId, previous.category_id, previous.service_modes);

      const skill = await tx
        .updateTable('skills')
        .set({
          status: online ? 'online' : 'offline',
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .where('status', '=', expected)
        .returningAll()
        .executeTakeFirstOrThrow();
      return this.present(skill);
    });
  }

  async recommend(userId: string, id: string) {
    return this.db.transaction().execute(async (tx) => {
      await this.lockOwner(tx, userId);
      const previous = await this.skillForOwner(tx, id, userId);
      if (previous.status !== 'online') throw new ApiError(40901, '只有已上架技能可以设为主推');
      await tx
        .updateTable('skills')
        .set({ is_recommended: false, updated_at: new Date() })
        .where('user_id', '=', userId)
        .where('is_recommended', '=', true)
        .where('id', '!=', id)
        .execute();
      const skill = await tx
        .updateTable('skills')
        .set({ is_recommended: true, updated_at: new Date() })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return this.present(skill);
    });
  }

  async review(
    id: string,
    body: ReviewSkillDto,
    reviewer: { ownerId?: string; auditorId?: string },
  ) {
    return this.db.transaction().execute((tx) => this.reviewIn(tx, id, body, reviewer));
  }

  async reviewIn(
    tx: Transaction<DB>,
    id: string,
    body: ReviewSkillDto,
    reviewer: { ownerId?: string; auditorId?: string; auditId?: string },
  ) {
    const reason = body.reason?.trim();
    if (body.decision === 'block' && !reason) throw new ApiError(40001, '请填写拒绝原因');

    const owner = await tx
      .selectFrom('skills')
      .select('user_id')
      .where('id', '=', id)
      .executeTakeFirst();
    if (!owner || (reviewer.ownerId && reviewer.ownerId !== owner.user_id)) {
      throw new ApiError(40302, '无权审核该技能');
    }
    await this.lockOwner(tx, owner.user_id);
    const previous = await this.skillForOwner(tx, id, owner.user_id);
    if (previous.status !== 'reviewing') throw new ApiError(40901, '技能审核状态已变化');

    const passed = body.decision === 'pass';
    if (passed)
      await this.requireEligible(tx, owner.user_id, previous.category_id, previous.service_modes);
    const pending = await tx
      .selectFrom('content_audits')
      .select('id')
      .where('biz_type', '=', 'skill')
      .where('biz_id', '=', id)
      .where('manual_result', 'is', null)
      .where('superseded_at', 'is', null)
      .orderBy('id', 'desc')
      .executeTakeFirst();
    if (!pending || (reviewer.auditId && pending.id !== reviewer.auditId))
      throw new ApiError(40901, '没有待审核的技能版本');

    const now = new Date();
    await tx
      .updateTable('content_audits')
      .set({
        manual_result: body.decision,
        auditor_id: reviewer.auditorId ?? null,
        audited_at: now,
      })
      .where('id', '=', pending.id)
      .execute();
    const saved = await tx
      .updateTable('skills')
      .set({
        status: passed ? 'online' : 'rejected',
        reject_reason: passed ? null : reason,
        updated_at: now,
      })
      .where('id', '=', id)
      .where('status', '=', 'reviewing')
      .returningAll()
      .executeTakeFirstOrThrow();
    if (passed) {
      await tx
        .updateTable('users')
        .set({ is_expert: true, updated_at: now })
        .where('id', '=', owner.user_id)
        .execute();
    }
    return this.present(saved);
  }

  async dashboard(userId: string) {
    const result = await sql<{
      pending_orders: number;
      active_orders: number;
      month_income: string;
      rating_avg: number;
    }>`select
        (select count(*)::int from orders where expert_id = ${userId} and status = 'paid') as pending_orders,
        (select count(*)::int from orders where expert_id = ${userId}
          and status in ('accepted', 'in_service', 'pending_confirm', 'disputed')) as active_orders,
        (select coalesce(sum(change), 0)::text from wallet_ledger where user_id = ${userId} and account = 'balance'
          and purpose = 'order_income' and created_at >= date_trunc('month', now(), 'Asia/Shanghai')) as month_income,
        (select coalesce(sum(rating_avg * rating_count) / nullif(sum(rating_count), 0), 0)::float8
          from skills where user_id = ${userId} and deleted_at is null) as rating_avg`.execute(
      this.db,
    );
    const summary = result.rows[0];
    return { ...summary, month_income: centsForResponse(summary.month_income) };
  }

  private async prepare(body: SaveSkillDto) {
    const title = body.title.trim();
    const description = body.description.trim();
    if (!title || !description) throw new ApiError(40001, '技能标题和描述不能为空');
    const results = await Promise.all([
      this.audit.audit('text', `${title}\n${description}`),
      ...(body.media ?? [])
        .filter(({ media_type }) => media_type === 'image')
        .map(({ url }) => this.audit.audit('image', url)),
    ]);
    if (results.includes('block')) throw new ApiError(46002, '技能内容审核未通过');
    return {
      category_id: body.category_id,
      title,
      description,
      price: body.price,
      price_unit: body.price_unit,
      service_modes: body.service_modes,
      service_radius_km: body.service_radius_km ?? null,
    };
  }

  private async lockOwner(tx: Transaction<DB>, userId: string) {
    const user = await tx
      .selectFrom('users')
      .select('status')
      .where('id', '=', userId)
      .forUpdate()
      .executeTakeFirst();
    if (user?.status !== 'active') throw new ApiError(40901, '当前账号无法管理技能');
  }

  private async skillForOwner(tx: Transaction<DB>, id: string, userId: string) {
    const skill = await tx
      .selectFrom('skills')
      .selectAll()
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .where('deleted_at', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (!skill) throw new ApiError(40302, '无权操作该技能');
    return skill;
  }

  private async requireEligible(
    tx: Transaction<DB>,
    userId: string,
    categoryId: number,
    modes: string[],
  ) {
    const verified = await tx
      .selectFrom('identity_verifications')
      .select('id')
      .where('user_id', '=', userId)
      .where('status', '=', 'passed')
      .executeTakeFirst();
    if (!verified) throw new ApiError(40301, '请先完成实名认证');

    const category = await tx
      .selectFrom('skill_categories')
      .select(['allow_onsite', 'need_qualification'])
      .where('id', '=', categoryId)
      .where('is_enabled', '=', true)
      .executeTakeFirst();
    if (!category) throw new ApiError(40001, '技能分类不可用');
    if (!category.allow_onsite && modes.includes('onsite')) {
      throw new ApiError(40001, '该分类不支持上门服务');
    }
    if (category.need_qualification) {
      const certificate = await tx
        .selectFrom('user_certifications')
        .select('id')
        .where('user_id', '=', userId)
        .where('cert_type', '=', 'qualification')
        .where('status', '=', 'approved')
        .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', new Date())]))
        .executeTakeFirst();
      if (!certificate) throw new ApiError(40302, '该分类需要审核通过的有效资质');
    }
  }

  private async replaceMedia(
    tx: Transaction<DB>,
    id: string,
    media: NonNullable<SaveSkillDto['media']>,
  ) {
    await tx.deleteFrom('skill_media').where('skill_id', '=', id).execute();
    if (media.length) {
      await tx
        .insertInto('skill_media')
        .values(
          media.map(({ media_type, url }, index) => ({
            skill_id: id,
            media_type,
            url,
            sort: index,
          })),
        )
        .execute();
    }
  }

  private async queueReview(tx: Transaction<DB>, skill: Skill) {
    await this.supersedePending(tx, skill.id);
    await tx
      .insertInto('content_audits')
      .values({
        biz_type: 'skill',
        biz_id: skill.id,
        content_type: 'text',
        content_ref: `${skill.title}\n${skill.description}`,
        machine_result: 'review',
      })
      .execute();
  }

  private async supersedePending(tx: Transaction<DB>, id: string) {
    await tx
      .updateTable('content_audits')
      .set({ superseded_at: new Date() })
      .where('biz_type', '=', 'skill')
      .where('biz_id', '=', id)
      .where('manual_result', 'is', null)
      .where('superseded_at', 'is', null)
      .execute();
  }

  private present(row: Skill) {
    return { ...row, price: centsForResponse(row.price) };
  }
}
