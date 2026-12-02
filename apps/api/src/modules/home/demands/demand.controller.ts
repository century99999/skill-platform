import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard, OptionalJwtGuard } from '../../../common/auth';
import type { Actor } from '../../../common/http';
import { DeviceRiskGuard } from '../../../common/request-security';
import { RequireVerified } from '../../../common/verified';
import { EntityIdDto } from '../home.dto';
import { CancelOrderDto } from '../orders/order.dto';
import { ApplyDemandDto, ChooseDemandDto, DemandPageDto, PublishDemandDto } from './demand.dto';
import { DemandRead } from './demand-read';
import { DemandService } from './demand.service';

@ApiTags('Demands')
@Controller('demands')
export class DemandController {
  constructor(
    private readonly demands: DemandService,
    private readonly read: DemandRead,
  ) {}

  @Post()
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, DeviceRiskGuard)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  publish(
    @CurrentActor() actor: Actor,
    @Body() body: PublishDemandDto,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.demands.publish(actor.sub, body, key);
  }

  @Get()
  @UseGuards(OptionalJwtGuard)
  list(@Query() query: DemandPageDto, @CurrentActor() actor?: Actor) {
    return this.read.list(actor?.sub, query);
  }

  @Get(':id')
  @UseGuards(OptionalJwtGuard)
  detail(@Param() { id }: EntityIdDto, @CurrentActor() actor?: Actor) {
    return this.read.detail(actor?.sub, id);
  }

  @Post(':id/like')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  like(@Param() { id }: EntityIdDto, @CurrentActor() actor: Actor) {
    return this.demands.like(actor.sub, id, true);
  }

  @Delete(':id/like')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  unlike(@Param() { id }: EntityIdDto, @CurrentActor() actor: Actor) {
    return this.demands.like(actor.sub, id, false);
  }

  @Post(':id/applications')
  @RequireVerified()
  apply(@Param() { id }: EntityIdDto, @CurrentActor() actor: Actor, @Body() body: ApplyDemandDto) {
    return this.demands.apply(actor.sub, id, body);
  }

  @Delete(':id/applications/me')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  withdraw(@Param() { id }: EntityIdDto, @CurrentActor() actor: Actor) {
    return this.demands.withdraw(actor.sub, id);
  }

  @Post(':id/choose')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  choose(
    @Param() { id }: EntityIdDto,
    @CurrentActor() actor: Actor,
    @Body() body: ChooseDemandDto,
  ) {
    return this.demands.choose(actor.sub, id, body.application_id);
  }

  @Get(':id/payment')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  payment(@Param() { id }: EntityIdDto, @CurrentActor() actor: Actor) {
    return this.demands.pendingPayment(actor.sub, id);
  }

  @Get(':id/close-preview')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  closePreview(@Param() { id }: EntityIdDto, @CurrentActor() actor: Actor) {
    return this.read.closePreview(actor.sub, id);
  }

  @Post(':id/close')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  close(@Param() { id }: EntityIdDto, @CurrentActor() actor: Actor, @Body() body: CancelOrderDto) {
    return this.demands.close(actor.sub, id, body.reason);
  }
}
