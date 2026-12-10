import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../../common/database';
import { encryptField } from '../../common/field-crypto';
import { ApiError } from '../../common/http';
import { ContentAudit } from '../../providers/content-audit.provider';
import { Storage, type UploadPurpose } from '../../providers/storage.provider';
import type {
  AgreementType,
  AppVersionDto,
  BannersDto,
  FeedbackDto,
  UploadAuditDto,
} from './config.dto';

const publicConfigKeys = [
  'platform_fee_rate',
  'support_entry',
  'feature_flags',
  'agreements',
  'contact_unlock_notice',
];

@Injectable()
export class ConfigService {
  constructor(
    private readonly db: Database,
    private readonly storage: Storage,
    private readonly audit: ContentAudit,
  ) {}

  async readConfig() {
    const rows = await this.db
      .selectFrom('app_configs')
      .select(['key', 'value'])
      .where('key', 'in', publicConfigKeys)
      .execute();
    return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  }

  async cities() {
    return this.db
      .selectFrom('cities')
      .selectAll()
      .orderBy('is_hot', 'desc')
      .orderBy('pinyin')
      .orderBy('code')
      .execute();
  }

  async banners(query: BannersDto) {
    const active = this.db
      .selectFrom('banners')
      .select(['id', 'position', 'image_url', 'jump_url', 'city_code', 'sort'])
      .where('position', '=', query.position ?? 'home_top')
      .where('start_at', '<=', sql<Date>`now()`)
      .where('end_at', '>', sql<Date>`now()`);
    const filtered = query.city_code
      ? active.where((eb) =>
          eb.or([eb('city_code', '=', query.city_code ?? ''), eb('city_code', 'is', null)]),
        )
      : active.where('city_code', 'is', null);
    return filtered.orderBy('sort').orderBy('id').execute();
  }

  async appVersion(query: AppVersionDto) {
    const platform = this.db
      .selectFrom('app_versions')
      .where('platform', '=', query.platform)
      .where('released_at', '<=', sql<Date>`now()`);
    const [latest, mandatory] = await Promise.all([
      platform
        .select(['version', 'build', 'download_url', 'release_notes', 'released_at'])
        .orderBy('build', 'desc')
        .executeTakeFirst(),
      platform
        .select('id')
        .where('build', '>', query.build)
        .where('force_update', '=', true)
        .executeTakeFirst(),
    ]);
    return {
      update_available: latest !== undefined && latest.build > query.build,
      force_update: mandatory !== undefined,
      current_build: query.build,
      latest: latest ?? null,
    };
  }

  async credentials(userId: string, purpose?: UploadPurpose) {
    return this.storage.issueUploadCredentials(userId, purpose);
  }

  async auditImage(userId: string, body: UploadAuditDto) {
    const source = await this.storage.checkImage(
      userId,
      body.url,
      body.biz_type === 'certification' ? 'qualification' : 'public',
    );
    const result = await this.audit.audit('image', source);
    const record = await this.db
      .insertInto('content_audits')
      .values({
        biz_type: 'upload',
        biz_id: userId,
        content_type: 'image',
        content_ref: body.url,
        machine_result: result,
        machine_labels: { declared_use: body.biz_type },
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (result === 'block') throw new ApiError(46002, '图片审核未通过');
    return { id: record.id, status: result === 'pass' ? 'approved' : 'pending' };
  }

  async feedback(body: FeedbackDto, userId?: string) {
    const category = body.category.trim();
    const content = body.content.trim();
    const contact = body.contact?.trim();
    if (!category || !content) throw new ApiError(40001, '反馈分类和内容不能为空');

    const saved = await this.db
      .insertInto('feedbacks')
      .values({
        user_id: userId ?? null,
        category,
        content,
        images: body.images ?? [],
        contact: contact ? encryptField(contact) : null,
      })
      .returning(['id', 'status'])
      .executeTakeFirstOrThrow();
    return saved;
  }

  async agreement(type: AgreementType) {
    const row = await this.db
      .selectFrom('app_configs')
      .select('value')
      .where('key', '=', 'agreements')
      .executeTakeFirst();
    const agreements = row?.value;
    const entry =
      agreements && typeof agreements === 'object' && !Array.isArray(agreements)
        ? agreements[type]
        : null;
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      typeof entry.title !== 'string'
    ) {
      throw new ApiError(40001, '协议未配置');
    }
    const url = typeof entry.url === 'string' ? entry.url : null;
    return { type, title: entry.title, url, available: url !== null };
  }
}
