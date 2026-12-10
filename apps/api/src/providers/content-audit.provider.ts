import { Injectable } from '@nestjs/common';
import type { Transaction } from 'kysely';
import type { DB } from '../common/database.generated';
import { hashField } from '../common/field-crypto';
import { ApiError } from '../common/http';
import { providerMode } from './account.providers';
import { requiredEnv } from '../common/env';
import { TencentApi } from './tencent-api';

export type AuditResult = 'pass' | 'review' | 'block';
export interface ContentAuditProvider {
  audit(type: 'text' | 'image', source: string): Promise<AuditResult>;
}

class MockContentAuditProvider implements ContentAuditProvider {
  async audit(type: 'text' | 'image', source: string): Promise<AuditResult> {
    return type === 'text' && source.includes('违规') ? 'block' : 'pass';
  }
}

type ModerationSettings = {
  region: string;
  textPolicy?: string;
  imagePolicy?: string;
};

function settings(): ModerationSettings {
  return {
    region: requiredEnv('TENCENT_MODERATION_REGION'),
    textPolicy: process.env.TENCENT_TMS_BIZ_TYPE,
    imagePolicy: process.env.TENCENT_IMS_BIZ_TYPE,
  };
}

export class TencentContentAuditProvider implements ContentAuditProvider {
  constructor(
    private readonly config = settings(),
    private readonly api = new TencentApi(),
  ) {}

  async audit(type: 'text' | 'image', source: string): Promise<AuditResult> {
    try {
      const text = type === 'text';
      const policy = text ? this.config.textPolicy : this.config.imagePolicy;
      const params = text
        ? { Content: Buffer.from(source, 'utf8').toString('base64') }
        : { FileUrl: source };
      const result = await this.api.call<{ Suggestion?: string }>({
        service: text ? 'tms' : 'ims',
        action: text ? 'TextModeration' : 'ImageModeration',
        version: '2020-12-29',
        region: this.config.region,
        body: { ...params, ...(policy ? { BizType: policy } : {}) },
      });
      switch (result.Suggestion) {
        case 'Pass':
          return 'pass';
        case 'Review':
          return 'review';
        case 'Block':
          return 'block';
        default:
          throw new Error('Unexpected moderation response');
      }
    } catch {
      throw new ApiError(50000, '内容审核服务暂不可用，请稍后重试');
    }
  }
}

@Injectable()
export class ContentAudit {
  private readonly provider: ContentAuditProvider =
    providerMode('CONTENT_AUDIT_PROVIDER', 'tencent') === 'mock'
      ? new MockContentAuditProvider()
      : new TencentContentAuditProvider();

  async audit(type: 'text' | 'image', source: string) {
    return this.provider.audit(type, source);
  }

  async submission(
    tx: Transaction<DB>,
    context: { scope: string; user: string; target?: string },
    type: 'text' | 'image',
    source: string,
  ): Promise<ApiError | undefined> {
    const key = hashField(
      'moderation-submission',
      JSON.stringify([context.scope, context.user, context.target, type, source]),
    );
    const existing = await tx
      .selectFrom('content_audits')
      .select('manual_result')
      .where('submission_key', '=', key)
      .executeTakeFirst();
    const result = existing ? (existing.manual_result ?? 'review') : await this.audit(type, source);
    if (result === 'pass') return;
    if (result === 'block') throw new ApiError(46002, '内容未通过审核');
    if (!existing) {
      await tx
        .insertInto('content_audits')
        .values({
          biz_type: 'submission',
          biz_id: '0',
          content_type: type,
          content_ref: source,
          machine_result: 'review',
          machine_labels: { scope: context.scope },
          submission_key: key,
        })
        .onConflict((conflict) => conflict.column('submission_key').doNothing())
        .execute();
    }
    // The caller returns this error from its transaction so the review survives.
    return new ApiError(46002, '内容待人工审核，请在审核后重试');
  }
}
