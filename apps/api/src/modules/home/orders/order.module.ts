import { Module } from '@nestjs/common';
import { AuthModule } from '../../../common/auth';
import { LedgerModule } from '../../../common/ledger';
import { ProvidersModule } from '../../../providers/providers.module';
import { CheckoutService } from './checkout.service';
import { DevPaymentController, OrderController, PaymentController } from './order.controller';
import { OrderPayments } from './order-payments.service';
import { OrderStateModule } from './order-state';
import { DemandModule } from '../demands/demand.module';
import { PaymentRecordsModule } from '../payment-records';
import { OrdersService } from './orders.service';

@Module({
  imports: [
    AuthModule,
    ProvidersModule,
    LedgerModule,
    OrderStateModule,
    DemandModule,
    PaymentRecordsModule,
  ],
  providers: [CheckoutService, OrdersService, OrderPayments],
  controllers: [
    OrderController,
    PaymentController,
    ...(process.env.NODE_ENV === 'development' ? [DevPaymentController] : []),
  ],
  exports: [OrdersService, OrderPayments],
})
export class OrderModule {}
