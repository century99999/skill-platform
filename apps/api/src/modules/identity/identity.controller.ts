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
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard } from '../../common/auth';
import { type Actor, type ApiRequest } from '../../common/http';
import { ProviderCallback } from '../../common/request-security';
import { RequireVerified } from '../../common/verified';
import { FaceVerification } from '../../providers/face.provider';
import { CertificationDto, FaceFinishDto, FaceStartDto } from './identity.dto';
import { IdentityService } from './identity.service';

@ApiTags('Identity')
@Controller('identity')
export class IdentityController {
  constructor(
    private readonly identity: IdentityService,
    private readonly face: FaceVerification,
  ) {}

  @Get('status')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  status(@CurrentActor() user: Actor) {
    return this.identity.status(user.sub);
  }

  @Post('face/start')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  start(@CurrentActor() user: Actor, @Body() body: FaceStartDto) {
    return this.identity.start(user.sub, body);
  }

  @Post('face/finish')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  finish(@CurrentActor() user: Actor, @Body() body: FaceFinishDto) {
    return this.identity.finish(body.biz_token, user.sub);
  }

  @Post('face/callback')
  @HttpCode(200)
  @ProviderCallback()
  @ApiHeader({ name: 'X-Face-Signature', required: true })
  async callback(@Req() req: RawBodyRequest<ApiRequest>, @Body() body: FaceFinishDto) {
    await this.face.provider.verifyCallback(
      req.rawBody ?? Buffer.alloc(0),
      req.get('x-face-signature') ?? '',
    );
    return this.identity.finish(body.biz_token);
  }

  @Get('face/redirect')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ProviderCallback()
  async redirect(@Query('state') state: unknown) {
    await this.identity.redirect(state);
    return { message: '请返回 App 查看核验状态' };
  }

  @Post('certifications')
  @Header('Cache-Control', 'no-store')
  @RequireVerified()
  submit(@CurrentActor() user: Actor, @Body() body: CertificationDto) {
    return this.identity.submitCertification(user.sub, body);
  }

  @Get('certifications')
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  certifications(@CurrentActor() user: Actor) {
    return this.identity.certifications(user.sub);
  }
}
