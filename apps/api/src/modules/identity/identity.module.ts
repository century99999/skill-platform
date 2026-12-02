import { Module } from '@nestjs/common';
import { AuthModule } from '../../common/auth';
import { VerifiedGuard } from '../../common/verified';
import { ProvidersModule } from '../../providers/providers.module';
import { IdentityController } from './identity.controller';
import { IdentityService } from './identity.service';

@Module({
  imports: [AuthModule, ProvidersModule],
  providers: [IdentityService, VerifiedGuard],
  controllers: [IdentityController],
  exports: [VerifiedGuard],
})
export class IdentityModule {}
