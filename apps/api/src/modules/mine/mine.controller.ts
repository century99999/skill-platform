import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard } from '../../common/auth';
import type { Actor } from '../../common/http';
import { RequireVerified } from '../../common/verified';
import { EntityIdDto, PageDto } from '../home/home.dto';
import { ReviewSkillDto, SaveSkillDto } from './skill.dto';
import { SkillService } from './skill.service';

@ApiTags('Mine')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('me')
export class MineController {
  constructor(private readonly skills: SkillService) {}

  @Get('skills')
  list(@CurrentActor() actor: Actor, @Query() page: PageDto) {
    return this.skills.mine(actor.sub, page);
  }

  @Post('skills')
  @RequireVerified()
  create(@CurrentActor() actor: Actor, @Body() body: SaveSkillDto) {
    return this.skills.create(actor.sub, body);
  }

  @Put('skills/:id')
  edit(@CurrentActor() actor: Actor, @Param() params: EntityIdDto, @Body() body: SaveSkillDto) {
    return this.skills.edit(actor.sub, params.id, body);
  }

  @Delete('skills/:id')
  remove(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.skills.remove(actor.sub, params.id);
  }

  @Post('skills/:id/online')
  @HttpCode(200)
  online(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.skills.setOnline(actor.sub, params.id, true);
  }

  @Post('skills/:id/offline')
  @HttpCode(200)
  offline(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.skills.setOnline(actor.sub, params.id, false);
  }

  @Post('skills/:id/recommend')
  @HttpCode(200)
  recommend(@CurrentActor() actor: Actor, @Param() params: EntityIdDto) {
    return this.skills.recommend(actor.sub, params.id);
  }

  @Get('expert/dashboard')
  dashboard(@CurrentActor() actor: Actor) {
    return this.skills.dashboard(actor.sub);
  }
}

@ApiTags('Development')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('dev/skills')
export class DevSkillReviewController {
  constructor(private readonly skills: SkillService) {}

  @Post(':id/review')
  @HttpCode(200)
  review(@CurrentActor() actor: Actor, @Param() params: EntityIdDto, @Body() body: ReviewSkillDto) {
    return this.skills.review(params.id, body, { ownerId: actor.sub });
  }
}
