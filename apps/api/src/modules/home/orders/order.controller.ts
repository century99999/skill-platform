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
  RawBodyRequest,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard } from '../../../common/auth';
import type { Actor, ApiRequest } from '../../../common/http';
import { DeviceRiskGuard, ProviderCallback } from '../../../common/request-security';
import { EntityIdDto } from '../home.dto';
import { CheckoutService } from './checkout.service';
import {
  CancelOrderDto,
  DisputeDto,
  DigitalDto,
  OptionalPointDto,
  OrderPageDto,
  OrderQuoteDto,
  PaymentChannelDto,
  PaymentNoticeDto,
  PayOrderDto,
  ReplyDto,
  ReviewDto,
  SosDto,
} from './order.dto';
import { OrderPayments } from './order-payments.service';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class OrderController {
  constructor(
    private readonly orders: OrdersService,
    private readonly checkout: CheckoutService,
    private readonly payments: OrderPayments,
  ) {}

  @Post('digital/pay')
  @HttpCode(200)
  digital(
    @CurrentActor() actor: Actor,
    @Body() body: DigitalDto,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.payments.digital(actor.sub, body, key);
  }

  @Get('payments/:id/status')
  status(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.payments.status(actor.sub, params.id);
  }

  @Post('orders/quote')
  @HttpCode(200)
  quote(@CurrentActor() actor: Actor, @Body() body: OrderQuoteDto) {
    return this.checkout.preview(actor.sub, body);
  }

  @Post('orders')
  @UseGuards(DeviceRiskGuard)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  create(
    @CurrentActor() actor: Actor,
    @Body() body: OrderQuoteDto,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.orders.create(actor.sub, body, key);
  }

  @Post('orders/:id/pay')
  @HttpCode(200)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  pay(
    @CurrentActor() actor: Actor,
    @Param() params: EntityIdDto,
    @Body() body: PayOrderDto,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.payments.initiate(actor.sub, params.id, body.channel, key);
  }

  @Get('orders')
  list(@CurrentActor() actor: Actor, @Query() page: OrderPageDto) {
    return this.orders.list(actor.sub, page);
  }

  @Get('orders/:id')
  detail(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.orders.detail(actor.sub, params.id);
  }

  @Post('orders/:id/accept')
  @HttpCode(200)
  accept(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.orders.accept(actor.sub, params.id);
  }

  @Post('orders/:id/reject')
  @HttpCode(200)
  reject(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.orders.reject(actor.sub, params.id);
  }

  @Post('orders/:id/checkin')
  @HttpCode(200)
  checkin(
    @CurrentActor() actor: Actor,
    @Param() params: EntityIdDto,
    @Body() body: OptionalPointDto,
  ) {
    return this.orders.checkin(actor.sub, params.id, body);
  }

  @Post('orders/:id/finish')
  @HttpCode(200)
  finish(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.orders.finish(actor.sub, params.id);
  }

  @Post('orders/:id/confirm')
  @HttpCode(200)
  confirm(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.orders.confirm(actor.sub, params.id);
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentActor() actor: Actor, @Param() params: EntityIdDto, @Body() body: CancelOrderDto) {
    return this.orders.cancel(actor.sub, params.id, body);
  }

  @Post('orders/:id/dispute')
  @HttpCode(200)
  dispute(@CurrentActor() actor: Actor, @Param() params: EntityIdDto, @Body() body: DisputeDto) {
    return this.orders.dispute(actor.sub, params.id, body);
  }

  @Post('orders/:id/review')
  review(@CurrentActor() actor: Actor, @Param() params: EntityIdDto, @Body() body: ReviewDto) {
    return this.orders.review(actor.sub, params.id, body);
  }

  @Post('reviews/:id/reply')
  @HttpCode(200)
  reply(@CurrentActor() actor: Actor, @Param() params: EntityIdDto, @Body() body: ReplyDto) {
    return this.orders.reply(actor.sub, params.id, body.content);
  }

  @Delete('orders/:id')
  delete(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.orders.remove(actor.sub, params.id);
  }

  @Post('orders/sos')
  @HttpCode(200)
  sos(@CurrentActor() actor: Actor, @Body() body: SosDto) {
    return this.orders.sos(actor.sub, body);
  }
}

@ApiTags('Payments')
@Controller('payments')
export class PaymentController {
  constructor(private readonly payments: OrderPayments) {}

  @Post(':channel/notify')
  @ProviderCallback()
  async channelCallback(
    @Param() params: PaymentChannelDto,
    @Req() req: RawBodyRequest<ApiRequest>,
    @Res() response: Response,
  ) {
    const headers = new globalThis.Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers.set(name, value);
    }
    await this.payments.channelNotice(params.channel, req.rawBody ?? Buffer.alloc(0), headers);
    if (params.channel === 'wechat') response.status(204).end();
    else response.status(200).type('text/plain').send('success');
  }

  @Post('notify/:channel')
  @HttpCode(200)
  @ProviderCallback()
  @ApiHeader({ name: 'X-Payment-Signature', required: true })
  callback(
    @Req() req: RawBodyRequest<ApiRequest>,
    @Param() params: PaymentChannelDto,
    @Body() body: PaymentNoticeDto,
  ) {
    return this.payments.onNotice(
      params.channel,
      body,
      req.rawBody ?? Buffer.alloc(0),
      req.get('x-payment-signature') ?? '',
    );
  }
}

@ApiTags('Development')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('dev/payments')
export class DevPaymentController {
  constructor(private readonly payments: OrderPayments) {}

  @Post(':id/succeed')
  @HttpCode(200)
  success(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.payments.devSucceed(actor.sub, params.id);
  }
}
