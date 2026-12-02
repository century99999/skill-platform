import { Module } from '@nestjs/common';
import { AuthModule } from '../../common/auth';
import { ProvidersModule } from '../../providers/providers.module';
import { ConfigModule } from '../config/config.module';
import { HomeController } from './home.controller';
import { HomeService } from './home.service';

@Module({
  imports: [AuthModule, ProvidersModule, ConfigModule],
  controllers: [HomeController],
  providers: [HomeService],
  exports: [HomeService],
})
export class HomeModule {}
