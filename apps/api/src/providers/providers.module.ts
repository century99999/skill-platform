import { Module } from '@nestjs/common';
import { DeviceRiskGuard } from '../common/request-security';
import { AccountProviders } from './account.providers';
import { FaceVerification } from './face.provider';
import { ContentAudit } from './content-audit.provider';
import { MapDistance } from './map.provider';
import { PaymentGateway } from './payment.provider';
import { PushNotifications } from './push.provider';
import { SocialProviders } from './social.providers';
import { Storage } from './storage.provider';

@Module({
  providers: [
    AccountProviders,
    ContentAudit,
    DeviceRiskGuard,
    FaceVerification,
    MapDistance,
    PaymentGateway,
    PushNotifications,
    SocialProviders,
    Storage,
  ],
  exports: [
    AccountProviders,
    ContentAudit,
    DeviceRiskGuard,
    FaceVerification,
    MapDistance,
    PaymentGateway,
    PushNotifications,
    SocialProviders,
    Storage,
  ],
})
export class ProvidersModule {}
