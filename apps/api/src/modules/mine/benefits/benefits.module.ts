import { Module } from '@nestjs/common';
import { AuthModule } from '../../../common/auth';
import { LedgerModule } from '../../../common/ledger';
import { ProvidersModule } from '../../../providers/providers.module';
import { WalletModule } from '../wallet/wallet.module';
import { ApplePurchases } from './apple-purchases.service';
import { BenefitsController } from './benefits.controller';
import { BenefitsService } from './benefits.service';

@Module({
  imports: [AuthModule, LedgerModule, ProvidersModule, WalletModule],
  providers: [BenefitsService, ApplePurchases],
  controllers: [BenefitsController],
  exports: [BenefitsService],
})
export class BenefitsModule {}
