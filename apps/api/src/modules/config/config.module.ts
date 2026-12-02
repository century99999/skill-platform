import { Module } from '@nestjs/common';
import { AuthModule } from '../../common/auth';
import { ProvidersModule } from '../../providers/providers.module';
import { ConfigController } from './config.controller';
import { ConfigService } from './config.service';

@Module({
  imports: [AuthModule, ProvidersModule],
  controllers: [ConfigController],
  providers: [ConfigService],
  exports: [ConfigService],
})
export class ConfigModule {}
