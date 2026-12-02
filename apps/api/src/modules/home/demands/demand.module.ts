import { Module } from '@nestjs/common';
import { AuthModule } from '../../../common/auth';
import { LedgerModule } from '../../../common/ledger';
import { ProvidersModule } from '../../../providers/providers.module';
import { IdentityModule } from '../../identity/identity.module';
import { OrderStateModule } from '../orders/order-state';
import { PaymentRecordsModule } from '../payment-records';
import { DemandController } from './demand.controller';
import { DemandRead } from './demand-read';
import { DemandStateMachine } from './demand-state';
import { DemandService } from './demand.service';

@Module({
  imports: [
    AuthModule,
    LedgerModule,
    ProvidersModule,
    IdentityModule,
    OrderStateModule,
    PaymentRecordsModule,
  ],
  providers: [DemandService, DemandRead, DemandStateMachine],
  controllers: [DemandController],
  exports: [DemandService],
})
export class DemandModule {}
