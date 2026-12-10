import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
  RawBodyRequest,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard } from '../../../common/auth';
import type { Actor, ApiRequest } from '../../../common/http';
import { ProviderCallback } from '../../../common/request-security';
import { appleAccountToken } from '../../../providers/apple-iap';
import { PageDto } from '../../home/home.dto';
import { WalletService } from '../wallet/wallet.service';
import { ApplePurchases } from './apple-purchases.service';
import {
  AppleNoticeDto,
  AppleVerifyDto,
  AvailableCouponsDto,
  CoinProductsDto,
  CouponPageDto,
} from './benefits.dto';
import { BenefitsService } from './benefits.service';

@ApiTags('Benefits')
@Controller()
export class BenefitsController {
  constructor(
    private readonly service: BenefitsService,
    private readonly apple: ApplePurchases,
    private readonly wallet: WalletService,
  ) {}

  @Get('coins/products')
  products(@Query() query: CoinProductsDto) {
    return this.service.coinProducts(query.platform ?? 'ios');
  }

  @Get('iap/apple/account-token')
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  accountToken(@CurrentActor() actor: Actor) {
    return { app_account_token: appleAccountToken(actor.sub) };
  }

  @Post('iap/apple/verify')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  verify(@CurrentActor() actor: Actor, @Body() body: AppleVerifyDto) {
    return this.apple.verify(actor.sub, body.signed_transaction);
  }

  @Post('iap/apple/notify')
  @HttpCode(200)
  @ProviderCallback()
  notice(@Body() body: AppleNoticeDto, @Req() req: RawBodyRequest<ApiRequest>) {
    return this.apple.notify(
      body.signedPayload,
      req.rawBody ?? Buffer.alloc(0),
      req.get('x-apple-signature') ?? '',
    );
  }

  @Get('me/coins/records')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  coinRecords(@CurrentActor() actor: Actor, @Query() page: PageDto) {
    return this.wallet.history(actor.sub, { ...page, account: 'coin' });
  }

  @Get('me/coupons')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  coupons(@CurrentActor() actor: Actor, @Query() query: CouponPageDto) {
    return this.service.coupons(actor.sub, query);
  }

  @Get('me/coupons/available')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  available(@CurrentActor() actor: Actor, @Query() query: AvailableCouponsDto) {
    return this.service.available(actor.sub, query);
  }

  @Get('me/grade')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  grade(@CurrentActor() actor: Actor) {
    return this.service.grade(actor.sub);
  }

  @Get('grade/privileges')
  privileges() {
    return this.service.privileges();
  }

  @Get('me/grade/tasks')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  tasks(@CurrentActor() actor: Actor) {
    return this.service.tasks(actor.sub);
  }

  @Get('vip/plans')
  plans() {
    return this.service.vipPlans();
  }
}
