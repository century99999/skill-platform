import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { sql } from 'kysely';
import { APP_GUARD } from '@nestjs/core';
import { AuthModule } from './common/auth';
import { Database, DatabaseModule } from './common/database';
import { RedisConnection, RedisModule } from './common/redis';
import { RequestSignatureGuard } from './common/request-security';
import { MetricsController, TelemetryModule } from './common/telemetry';
import { TrafficGuard, TrafficModule } from './common/traffic';
import { AdminModule } from './modules/admin/admin.module';
import { AccountModule } from './modules/account/account.module';
import { ConfigModule } from './modules/config/config.module';
import { ChannelReconciliationModule } from './modules/home/channel-reconciliation';
import { ExternalFundsModule } from './modules/home/external-funds';
import { HomeModule } from './modules/home/home.module';
import { MineModule } from './modules/mine/mine.module';
import { IdentityModule } from './modules/identity/identity.module';
import { AccountJobs } from './jobs/account-jobs';
import { PushJobs } from './jobs/push-jobs';
import { ProvidersModule } from './providers/providers.module';
import { OrderJobs } from './jobs/order-jobs';
import { DemandModule } from './modules/home/demands/demand.module';
import { OrderModule } from './modules/home/orders/order.module';
import { UserModule } from './modules/user/user.module';
import { BenefitsModule } from './modules/mine/benefits/benefits.module';
import { WalletModule } from './modules/mine/wallet/wallet.module';

@ApiTags('Health')
@Controller('health')
class HealthController {
  constructor(
    private readonly database: Database,
    private readonly redis: RedisConnection,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get(['', 'ready'])
  @ApiOkResponse({ description: 'PostgreSQL 与 Redis 均可用' })
  @ApiServiceUnavailableResponse({ description: '依赖服务暂不可用' })
  async get() {
    const checks = await Promise.allSettled([
      sql`select 1`.execute(this.database),
      this.redis.ping(),
    ]);
    if (checks.some((result) => result.status === 'rejected')) {
      throw new ServiceUnavailableException();
    }
    return { status: 'ok', postgres: 'ok', redis: 'ok' };
  }
}

@Module({
  imports: [
    DatabaseModule,
    ProvidersModule,
    RedisModule,
    TelemetryModule,
    TrafficModule,
    AuthModule,
    AccountModule,
    AdminModule,
    ConfigModule,
    IdentityModule,
    HomeModule,
    ExternalFundsModule,
    ChannelReconciliationModule,
    MineModule,
    OrderModule,
    DemandModule,
    WalletModule,
    UserModule,
    BenefitsModule,
  ],
  providers: [
    AccountJobs,
    OrderJobs,
    PushJobs,
    { provide: APP_GUARD, useExisting: TrafficGuard },
    { provide: APP_GUARD, useClass: RequestSignatureGuard },
  ],
  controllers: [HealthController, MetricsController],
})
export class AppModule {}
