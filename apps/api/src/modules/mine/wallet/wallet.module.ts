import { Module } from '@nestjs/common';
import { AuthModule } from '../../../common/auth';
import { LedgerModule } from '../../../common/ledger';
import { IdentityModule } from '../../identity/identity.module';
import { ProvidersModule } from '../../../providers/providers.module';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  imports: [AuthModule, IdentityModule, ProvidersModule, LedgerModule],
  providers: [WalletService],
  controllers: [WalletController],
  exports: [WalletService],
})
export class WalletModule {}
