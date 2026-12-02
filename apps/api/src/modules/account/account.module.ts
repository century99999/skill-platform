import { Module } from '@nestjs/common';
import { AuthModule } from '../../common/auth';
import { ProvidersModule } from '../../providers/providers.module';
import { AccountController, AuthController } from './account.controller';
import { AccountService } from './account.service';
import { DeletionService } from './deletion.service';
import { SmsService } from './sms.service';

@Module({
  imports: [AuthModule, ProvidersModule],
  controllers: [AccountController, AuthController],
  providers: [AccountService, DeletionService, SmsService],
  exports: [DeletionService],
})
export class AccountModule {}
