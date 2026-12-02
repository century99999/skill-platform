import { Module } from '@nestjs/common';
import { DeviceRiskGuard } from '../common/request-security';
import { AccountProviders } from './account.providers';
import { ContentAudit } from './content-audit.provider';
import { Storage } from './storage.provider';

@Module({
  providers: [AccountProviders, ContentAudit, DeviceRiskGuard, Storage],
  exports: [AccountProviders, ContentAudit, DeviceRiskGuard, Storage],
})
export class ProvidersModule {}
