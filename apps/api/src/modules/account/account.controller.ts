import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard } from '../../common/auth';
import { ApiError, type Actor, type ApiRequest } from '../../common/http';
import { DeviceRiskGuard } from '../../common/request-security';
import {
  AppleLoginDto,
  ChangePasswordDto,
  ChangePhoneDto,
  DeleteAccountDto,
  InitProfileDto,
  PasswordLoginDto,
  RefreshDto,
  ResetPasswordDto,
  SendSmsDto,
  SmsLoginDto,
  WechatLoginDto,
} from './account.dto';
import { AccountService } from './account.service';
import { DeletionService } from './deletion.service';
import { SmsService } from './sms.service';

function device(req: ApiRequest) {
  const value = req.get('x-device-id');
  if (value && !/^[A-Za-z0-9_.-]{1,128}$/.test(value)) {
    throw new ApiError(40001, '设备标识无效');
  }
  return value;
}

@ApiTags('Account')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly account: AccountService,
    private readonly sms: SmsService,
  ) {}

  @Post('sms-code')
  @HttpCode(200)
  @UseGuards(DeviceRiskGuard)
  sendSms(@Body() body: SendSmsDto, @Req() req: ApiRequest) {
    return this.sms.send(body.phone, body.scene, req.ip ?? req.socket.remoteAddress ?? '');
  }

  @Post('login/sms')
  @HttpCode(200)
  @UseGuards(DeviceRiskGuard)
  loginSms(@Body() body: SmsLoginDto, @Req() req: ApiRequest) {
    return this.account.loginSms(body, device(req));
  }

  @Post('login/password')
  @HttpCode(200)
  @UseGuards(DeviceRiskGuard)
  loginPassword(@Body() body: PasswordLoginDto, @Req() req: ApiRequest) {
    return this.account.loginPassword(
      body.phone,
      body.password,
      req.ip ?? req.socket.remoteAddress ?? '',
      device(req),
    );
  }

  @Post('login/wechat')
  @HttpCode(200)
  @UseGuards(DeviceRiskGuard)
  loginWechat(@Body() body: WechatLoginDto, @Req() req: ApiRequest) {
    return this.account.loginOAuth('wechat', body.code, body, device(req));
  }

  @Post('login/apple/nonce')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  appleNonce() {
    return this.account.appleNonce();
  }

  @Post('login/apple')
  @HttpCode(200)
  @UseGuards(DeviceRiskGuard)
  loginApple(@Body() body: AppleLoginDto, @Req() req: ApiRequest) {
    return this.account.loginOAuth('apple', body.identity_token, body, device(req), body.nonce);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() body: RefreshDto) {
    return this.account.refresh(body.refresh_token);
  }

  @Post('logout')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  logout(@CurrentActor() actor: Actor) {
    return this.account.logout(actor);
  }
}

@ApiTags('Account')
@Controller('account')
export class AccountController {
  constructor(
    private readonly account: AccountService,
    private readonly deletion: DeletionService,
  ) {}

  @Post('profile/init')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  initProfile(@CurrentActor() actor: Actor, @Body() body: InitProfileDto) {
    return this.account.initProfile(actor, body);
  }

  @Put('password')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  changePassword(@CurrentActor() actor: Actor, @Body() body: ChangePasswordDto) {
    return this.account.changePassword(actor, body);
  }

  @Post('password/reset')
  @HttpCode(200)
  @UseGuards(DeviceRiskGuard)
  resetPassword(@Body() body: ResetPasswordDto) {
    return this.account.resetPassword(body);
  }

  @Put('phone')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, DeviceRiskGuard)
  changePhone(@CurrentActor() actor: Actor, @Body() body: ChangePhoneDto) {
    return this.account.changePhone(actor, body);
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  me(@CurrentActor() actor: Actor) {
    return this.account.me(actor);
  }

  @Post('deletion')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, DeviceRiskGuard)
  requestDeletion(@CurrentActor() actor: Actor, @Body() body: DeleteAccountDto) {
    return this.deletion.request(actor, body.code, body.reason);
  }

  @Delete('deletion')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  cancelDeletion(@CurrentActor() actor: Actor) {
    return this.deletion.cancel(actor);
  }
}
