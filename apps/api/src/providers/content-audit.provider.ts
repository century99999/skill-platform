import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/http';
import { providerMode } from './account.providers';

export type AuditResult = 'pass' | 'review' | 'block';
export interface ContentAuditProvider {
  audit(type: 'text' | 'image', source: string): Promise<AuditResult>;
}

class MockContentAuditProvider implements ContentAuditProvider {
  async audit(type: 'text' | 'image', source: string): Promise<AuditResult> {
    return type === 'text' && source.includes('违规') ? 'block' : 'pass';
  }
}

class TencentContentAuditProvider implements ContentAuditProvider {
  async audit(): Promise<AuditResult> {
    throw new ApiError(50000, '内容审核服务未配置');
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
}
