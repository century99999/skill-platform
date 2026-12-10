import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../../common/database';
import { decryptField } from '../../common/field-crypto';
import { ApiError } from '../../common/http';
import { makePage, readCursor } from '../../common/pagination';
import { Storage } from '../../providers/storage.provider';
import { SkillService } from '../mine/skill.service';
import { AdminAudit, type AdminActor } from './admin-audit';
import type { AdminListDto, AdminModerationDto, AdminReportDto } from './admin.dto';

const profileFields = { avatar: 'avatar_url', nickname: 'nickname', bio: 'bio' } as const;
const moderationFields = [
  'id',
  'biz_type',
  'biz_id',
  'content_type',
  'content_ref',
  'created_at',
] as const;

@Injectable()
export class AdminOperations {
  constructor(
    private readonly db: Database,
    private readonly audit: AdminAudit,
    private readonly skills: SkillService,
    private readonly storage: Storage,
  ) {}

  async moderation(page: AdminListDto) {
    const scope = 'admin:moderation';
    const cursor = readCursor(page.cursor, scope);
    let query = this.db
      .selectFrom('content_audits')
      .select(moderationFields)
      .where('machine_result', '=', 'review')
      .where('manual_result', 'is', null)
      .where('superseded_at', 'is', null);
    if (cursor) query = query.where('id', '<', cursor.id);
    const limit = page.limit ?? 30;
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({
        ...row,
        content_ref:
          row.content_type === 'image' &&
          (row.biz_type === 'certification' || row.biz_type === 'upload')
            ? (this.storage.privateReadUrl(row.content_ref) ??
              (row.biz_type === 'certification' ? '' : row.content_ref))
            : row.content_ref,
        sort_key: row.id,
      })),
      limit,
      scope,
    );
  }

  moderate(actor: AdminActor, id: string, dto: AdminModerationDto) {
    if (dto.decision === 'block' && !dto.reason?.trim())
      throw new ApiError(40001, '请填写拒绝原因');
    return this.audit.run(actor, 'moderate', 'content_audit', id, async (tx) => {
      const pending = tx
        .selectFrom('content_audits')
        .select(moderationFields)
        .where('id', '=', id)
        .where('machine_result', '=', 'review')
        .where('manual_result', 'is', null)
        .where('superseded_at', 'is', null);
      const current = await pending.executeTakeFirst();
      if (!current) throw new ApiError(40901, '内容已处理或已被新版本替换');
      if (current.biz_type === 'skill') {
        return this.skills.reviewIn(tx, current.biz_id, dto, { auditorId: actor.id, auditId: id });
      }

      const field = profileFields[current.biz_type as keyof typeof profileFields];
      if (field) {
        const owner = await tx
          .selectFrom('users')
          .select('id')
          .where('id', '=', current.biz_id)
          .where('status', '=', 'active')
          .forUpdate()
          .executeTakeFirst();
        if (!owner) throw new ApiError(40901, '用户状态已变化');
      }
      const entry = await pending.forUpdate().executeTakeFirst();
      if (!entry) throw new ApiError(40901, '内容已处理或已被新版本替换');
      const passed = dto.decision === 'pass';
      const status = passed ? 'approved' : 'rejected';
      const now = new Date();
      if (field && passed) {
        await tx
          .updateTable('users')
          .set({ [field]: entry.content_ref, updated_at: now })
          .where('id', '=', entry.biz_id)
          .execute();
      }
      const update =
        entry.biz_type === 'certification'
          ? tx
              .updateTable('user_certifications')
              .set({ status })
              .where('id', '=', entry.biz_id)
              .where('status', '=', 'pending')
          : entry.biz_type === 'video' || entry.biz_type === 'comment'
            ? tx
                .updateTable(entry.biz_type === 'video' ? 'videos' : 'video_comments')
                .set({ audit_status: status })
                .where('id', '=', entry.biz_id)
                .where('audit_status', '=', 'reviewing')
                .where('is_deleted', '=', false)
            : null;
      if (update && !(await update.executeTakeFirst()).numUpdatedRows) {
        throw new ApiError(40901, '待审核对象状态已变化');
      }
      await tx
        .updateTable('content_audits')
        .set({ manual_result: dto.decision, auditor_id: actor.id, audited_at: now })
        .where('id', '=', id)
        .where('manual_result', 'is', null)
        .execute();
      return { id, decision: dto.decision };
    });
  }

  async users(page: AdminListDto) {
    const q = page.q?.trim();
    const scope = `admin:users:${page.status ?? ''}:${q ?? ''}`;
    const cursor = readCursor(page.cursor, scope);
    let query = this.db
      .selectFrom('users')
      .select(['id', 'nickname', 'city_code', 'status', 'is_expert', 'created_at'])
      .where('role', '=', 'user');
    if (q)
      query = query.where(
        sql<boolean>`position(lower(${q}) in lower(nickname)) > 0 or id::text = ${q}`,
      );
    if (page.status) query = query.where('status', '=', page.status);
    if (cursor) query = query.where('id', '<', cursor.id);
    const limit = page.limit ?? 30;
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({ ...row, sort_key: row.id })),
      limit,
      scope,
    );
  }

  ban(actor: AdminActor, id: string, banned: boolean) {
    return this.audit.run(actor, banned ? 'ban' : 'unban', 'user', id, async (tx) => {
      const now = new Date();
      const updated = await tx
        .updateTable('users')
        .set({ status: banned ? 'banned' : 'active', updated_at: now })
        .where('id', '=', id)
        .where('role', '=', 'user')
        .where('status', '=', banned ? 'active' : 'banned')
        .returning(['id', 'status'])
        .executeTakeFirst();
      if (!updated) throw new ApiError(40901, '用户状态已变化');
      if (banned) {
        await tx
          .updateTable('refresh_tokens')
          .set({ revoked_at: now })
          .where('user_id', '=', id)
          .where('revoked_at', 'is', null)
          .execute();
      }
      return updated;
    });
  }

  identity(actor: AdminActor, id: string) {
    return this.audit.run(actor, 'view_identity', 'user', id, async (tx) => {
      const row = await tx
        .selectFrom('identity_verifications')
        .select(['real_name_enc', 'id_card_enc', 'verified_at'])
        .where('user_id', '=', id)
        .where('status', '=', 'passed')
        .executeTakeFirst();
      if (!row) return { status: 'unverified' };
      const name = Array.from(decryptField(row.real_name_enc));
      const card = decryptField(row.id_card_enc);
      return {
        status: 'passed',
        real_name: `${name[0] ?? ''}**`,
        id_card: /^\d{17}[\dXx]$/.test(card)
          ? `**************${card.slice(-4)}`
          : '******************',
        verified_at: row.verified_at,
      };
    });
  }

  async reports(page: AdminListDto) {
    const scope = `admin:reports:${page.status ?? ''}`;
    const cursor = readCursor(page.cursor, scope);
    let query = this.db
      .selectFrom('reports as r')
      .innerJoin('report_reasons as reason', 'reason.id', 'r.reason_id')
      .select([
        'r.id',
        'r.target_type',
        'r.target_id',
        'r.content',
        'r.images',
        'r.status',
        'r.handle_result',
        'r.created_at',
        'reason.name as reason',
      ]);
    if (page.status) query = query.where('r.status', '=', page.status);
    if (cursor) query = query.where('r.id', '<', cursor.id);
    const limit = page.limit ?? 30;
    const rows = await query
      .orderBy('r.id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({ ...row, sort_key: row.id })),
      limit,
      scope,
    );
  }

  resolveReport(actor: AdminActor, id: string, dto: AdminReportDto) {
    const reason = dto.reason.trim();
    if (!reason) throw new ApiError(40001, '请填写处理说明');
    return this.audit.run(actor, 'report_resolve', 'report', id, async (tx) => {
      const updated = await tx
        .updateTable('reports')
        .set({ status: dto.status, handle_result: reason, handled_by: actor.id })
        .where('id', '=', id)
        .where('status', '=', 'pending')
        .returning(['id', 'status'])
        .executeTakeFirst();
      if (!updated) throw new ApiError(40901, '举报已处理');
      return updated;
    });
  }

  async auditLogs(page: AdminListDto) {
    const scope = 'admin:audit';
    const cursor = readCursor(page.cursor, scope);
    let query = this.db.selectFrom('admin_audit_logs').selectAll();
    if (cursor) query = query.where('id', '<', cursor.id);
    const limit = page.limit ?? 30;
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({ ...row, sort_key: row.id })),
      limit,
      scope,
    );
  }

  async risk(limit: number) {
    const [shared, cancellations, repeated] = await Promise.all([
      sql<{ account_count: number; last_seen: Date }>`
        select count(distinct user_id)::int as account_count, max(created_at) as last_seen
        from refresh_tokens
        where device_id is not null and device_id <> '' and created_at >= now() - interval '30 days'
        group by device_id having count(distinct user_id) >= 3
        order by account_count desc, last_seen desc limit ${limit}`.execute(this.db),
      sql<{ user_id: string; order_count: number }>`
        select buyer_id::text as user_id, count(*)::int as order_count from orders
        where demand_id is null and status in ('cancelled','refunded') and created_at >= now() - interval '30 days'
        group by buyer_id having count(*) >= 5 order by order_count desc, buyer_id limit ${limit}`.execute(
        this.db,
      ),
      sql<{ buyer_id: string; expert_id: string; order_count: number }>`
        select buyer_id::text, expert_id::text, count(*)::int as order_count from orders
        where demand_id is null and status = 'completed' and created_at >= now() - interval '30 days'
        group by buyer_id, expert_id having count(*) >= 5 order by order_count desc, buyer_id, expert_id limit ${limit}`.execute(
        this.db,
      ),
    ]);
    return {
      shared_devices: shared.rows,
      frequent_cancellations: cancellations.rows,
      repeated_pairs: repeated.rows,
    };
  }
}
