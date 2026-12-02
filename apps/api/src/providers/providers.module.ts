import { Module } from '@nestjs/common';
import { DeviceRiskGuard } from '../common/request-security';
import { AccountProviders } from './account.providers';
import { FaceVerification } from './face.provider';
import { ContentAudit } from './content-audit.provider';
import { MapDistance } from './map.provider';
import { Storage } from './storage.provider';

@Module({
  providers: [
    AccountProviders,
    ContentAudit,
    DeviceRiskGuard,
    FaceVerification,
    MapDistance,
    Storage,
  ],
  exports: [
    AccountProviders,
    ContentAudit,
    DeviceRiskGuard,
    FaceVerification,
    MapDistance,
    Storage,
  ],
})
export class ProvidersModule {}
