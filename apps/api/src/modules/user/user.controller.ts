import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  RawBodyRequest,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard, OptionalJwtGuard } from '../../common/auth';
import type { Actor, ApiRequest } from '../../common/http';
import { DeviceRiskGuard, ProviderCallback } from '../../common/request-security';
import { PushNotifications } from '../../providers/push.provider';
import { EntityIdDto, PageDto } from '../home/home.dto';
import { ContactService } from './contact.service';
import { ImService } from './im.service';
import { SocialLists } from './social-lists';
import {
  ContactPatchDto,
  ImCallbackDto,
  ProfilePatchDto,
  ReportDto,
  SettingsDto,
} from './user.dto';
import { UserService } from './user.service';

@ApiTags('Social')
@Controller()
export class UserController {
  constructor(
    private readonly users: UserService,
    private readonly contacts: ContactService,
  ) {}

  @Get('users/:id')
  @UseGuards(OptionalJwtGuard)
  profile(@Param() { id }: EntityIdDto, @CurrentActor() viewer?: Actor) {
    return this.users.profile(viewer?.sub, id);
  }

  @Put('me/profile')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  updateProfile(@CurrentActor() viewer: Actor, @Body() patch: ProfilePatchDto) {
    return this.users.updateProfile(viewer.sub, patch);
  }

  @Post('users/:id/follow')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  follow(@Param() { id }: EntityIdDto, @CurrentActor() viewer: Actor) {
    return this.users.follow(viewer.sub, id, true);
  }

  @Delete('users/:id/follow')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  unfollow(@Param() { id }: EntityIdDto, @CurrentActor() viewer: Actor) {
    return this.users.follow(viewer.sub, id, false);
  }

  @Post('users/:id/block')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  block(@Param() { id }: EntityIdDto, @CurrentActor() viewer: Actor) {
    return this.users.block(viewer.sub, id, true);
  }

  @Delete('users/:id/block')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  unblock(@Param() { id }: EntityIdDto, @CurrentActor() viewer: Actor) {
    return this.users.block(viewer.sub, id, false);
  }

  @Get('report-reasons')
  reasons() {
    return this.users.reasons();
  }

  @Post('reports')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  report(@CurrentActor() viewer: Actor, @Body() body: ReportDto) {
    return this.users.report(viewer.sub, body);
  }

  @Post('users/:id/visit')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  visit(@Param() { id }: EntityIdDto, @CurrentActor() viewer: Actor) {
    return this.users.visit(viewer.sub, id);
  }

  @Get('users/:id/contact')
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  contact(@Param() { id }: EntityIdDto, @CurrentActor() viewer: Actor) {
    return this.contacts.status(viewer.sub, id);
  }

  @Post('users/:id/contact/unlock')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, DeviceRiskGuard)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  unlock(
    @Param() { id }: EntityIdDto,
    @CurrentActor() viewer: Actor,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.contacts.unlock(viewer.sub, id, key);
  }

  @Put('me/contact')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  configure(@CurrentActor() viewer: Actor, @Body() dto: ContactPatchDto) {
    return this.contacts.configure(viewer.sub, dto);
  }
}

@ApiTags('Social')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('me')
export class SocialListsController {
  constructor(
    private readonly users: UserService,
    private readonly lists: SocialLists,
    private readonly push: PushNotifications,
  ) {}

  @Get('following')
  following(@CurrentActor() viewer: Actor, @Query() page: PageDto) {
    return this.lists.follows(viewer.sub, 'following', page);
  }

  @Get('followers')
  followers(@CurrentActor() viewer: Actor, @Query() page: PageDto) {
    return this.lists.follows(viewer.sub, 'followers', page);
  }

  @Get('likes')
  likes(@CurrentActor() viewer: Actor, @Query() page: PageDto) {
    return this.lists.likes(viewer.sub, page);
  }

  @Get('liked-by')
  likedBy(@CurrentActor() viewer: Actor, @Query() page: PageDto) {
    return this.lists.likedBy(viewer.sub, page);
  }

  @Get('blocks')
  blocks(@CurrentActor() viewer: Actor, @Query() page: PageDto) {
    return this.lists.blocks(viewer.sub, page);
  }

  @Get('visitors')
  visitors(@CurrentActor() viewer: Actor, @Query() page: PageDto) {
    return this.lists.visitors(viewer.sub, page);
  }

  @Get('settings')
  settings(@CurrentActor() viewer: Actor) {
    return this.users.settings(viewer.sub);
  }

  @Get('push')
  @Header('Cache-Control', 'no-store')
  pushSettings(@CurrentActor() viewer: Actor) {
    return this.push.provider?.deviceSettings(viewer.sub) ?? null;
  }

  @Put('settings')
  updateSettings(@CurrentActor() viewer: Actor, @Body() dto: SettingsDto) {
    return this.users.updateSettings(viewer.sub, dto);
  }
}

@ApiTags('IM')
@Controller('im')
export class ImController {
  constructor(private readonly im: ImService) {}

  @Get('usersig')
  @Header('Cache-Control', 'no-store')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  async sign(@CurrentActor() viewer: Actor) {
    return { user_id: viewer.sub, ...(await this.im.sign(viewer.sub)) };
  }

  @Post('tencent/callback')
  @ProviderCallback()
  async tencentCallback(
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
    @Res() response: Response,
  ) {
    response.status(200).json(await this.im.tencentCallback(query, body));
  }

  @Post('callback')
  @HttpCode(200)
  @ProviderCallback()
  @ApiHeader({ name: 'X-IM-Signature', required: true })
  callback(@Body() dto: ImCallbackDto, @Req() req: RawBodyRequest<ApiRequest>) {
    return this.im.callback(dto, req.rawBody ?? Buffer.alloc(0), req.get('x-im-signature') ?? '');
  }
}
