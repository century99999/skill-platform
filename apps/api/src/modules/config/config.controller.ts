import { Body, Controller, Get, Header, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard, OptionalJwtGuard } from '../../common/auth';
import type { Actor } from '../../common/http';
import {
  AgreementDto,
  AppVersionDto,
  BannersDto,
  FeedbackDto,
  UploadAuditDto,
  UploadCredentialsDto,
} from './config.dto';
import { ConfigService } from './config.service';

@ApiTags('Config')
@Controller()
export class ConfigController {
  constructor(private readonly config: ConfigService) {}

  @Get('config')
  read() {
    return this.config.readConfig();
  }

  @Get('cities')
  cities() {
    return this.config.cities();
  }

  @Get('banners')
  banners(@Query() query: BannersDto) {
    return this.config.banners(query);
  }

  @Get('upload/credentials')
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  uploadCredentials(@CurrentActor() actor: Actor, @Query() query: UploadCredentialsDto) {
    return this.config.credentials(actor.sub, query.purpose);
  }

  @Post('upload/audit')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  auditImage(@CurrentActor() actor: Actor, @Body() body: UploadAuditDto) {
    return this.config.auditImage(actor.sub, body);
  }

  @Get('app/version')
  appVersion(@Query() query: AppVersionDto) {
    return this.config.appVersion(query);
  }

  @Post('feedbacks')
  @UseGuards(OptionalJwtGuard)
  feedback(@CurrentActor() actor: Actor | undefined, @Body() body: FeedbackDto) {
    return this.config.feedback(body, actor?.sub);
  }

  @Get('agreements/:type')
  agreement(@Param() query: AgreementDto) {
    return this.config.agreement(query.type);
  }
}
