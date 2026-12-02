import { Body, Controller, Get, Headers, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard } from '../../../common/auth';
import type { Actor } from '../../../common/http';
import { DeviceRiskGuard } from '../../../common/request-security';
import { RequireVerified } from '../../../common/verified';
import { PageDto } from '../../home/home.dto';
import { LedgerPageDto, WithdrawDto } from './wallet.dto';
import { WalletService } from './wallet.service';

@ApiTags('Wallet')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('me')
export class WalletController {
  constructor(private readonly service: WalletService) {}

  @Get('wallet')
  wallet(@CurrentActor() actor: Actor) {
    return this.service.wallet(actor.sub);
  }

  @Get('wallet/ledger')
  history(@CurrentActor() actor: Actor, @Query() page: LedgerPageDto) {
    return this.service.history(actor.sub, page);
  }

  @Post('withdrawals')
  @RequireVerified()
  @UseGuards(DeviceRiskGuard)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  request(
    @CurrentActor() actor: Actor,
    @Body() body: WithdrawDto,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.service.request(actor.sub, body, key);
  }

  @Get('withdrawals')
  records(@CurrentActor() actor: Actor, @Query() page: PageDto) {
    return this.service.withdrawals(actor.sub, page);
  }
}
