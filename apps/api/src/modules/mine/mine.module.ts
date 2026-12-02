import { Module } from '@nestjs/common';
import { AuthModule } from '../../common/auth';
import { IdentityModule } from '../identity/identity.module';
import { ProvidersModule } from '../../providers/providers.module';
import { DevSkillReviewController, MineController } from './mine.controller';
import { SkillService } from './skill.service';

@Module({
  imports: [AuthModule, IdentityModule, ProvidersModule],
  controllers: [
    MineController,
    ...(process.env.NODE_ENV === 'development' ? [DevSkillReviewController] : []),
  ],
  providers: [SkillService],
  exports: [SkillService],
})
export class MineModule {}
