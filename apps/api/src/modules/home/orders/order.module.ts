import { Module } from '@nestjs/common';
import { AuthModule } from '../../../common/auth';
import { LedgerModule } from '../../../common/ledger';
import { ProvidersModule } from '../../../providers/providers.module';
import { CheckoutService } from './checkout.service';
import { DevPaymentController, OrderController, PaymentController } from './order.controller';
import { OrderPayments } from './order-payments.service';
import { OrderStateMachine } from './order-state';
import { OrdersService } from './orders.service';

@Module({
  imports: [AuthModule, ProvidersModule, LedgerModule],
  providers: [CheckoutService, OrdersService, OrderPayments, OrderStateMachine],
  controllers: [
    OrderController,
    PaymentController,
    ...(process.env.NODE_ENV === 'development' ? [DevPaymentController] : []),
  ],
  exports: [OrdersService, OrderPayments, OrderStateMachine],
})
export class OrderModule {}
