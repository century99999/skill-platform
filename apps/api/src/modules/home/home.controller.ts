import { Body, Controller, Get, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentActor, JwtAuthGuard, OptionalJwtGuard } from '../../common/auth';
import type { Actor } from '../../common/http';
import {
  BrowseSkillsDto,
  CityDto,
  CoordinatesDto,
  EntityIdDto,
  LocationDto,
  NearbySkillsDto,
  NearbyUsersDto,
  SearchDto,
} from './home.dto';
import { HomeService } from './home.service';

@ApiTags('Home')
@Controller()
export class HomeController {
  constructor(private readonly home: HomeService) {}

  @Get('home/feed')
  @UseGuards(OptionalJwtGuard)
  feed(@Query() query: CityDto, @CurrentActor() actor?: Actor) {
    return this.home.feed(query.city_code, actor?.sub);
  }

  @Get('categories')
  categories() {
    return this.home.categories();
  }

  @Get('skills')
  @UseGuards(OptionalJwtGuard)
  skills(@Query() query: BrowseSkillsDto, @CurrentActor() actor?: Actor) {
    return this.home.skills(query, actor?.sub);
  }

  @Get('skills/:id')
  @UseGuards(OptionalJwtGuard)
  skill(
    @Param() params: EntityIdDto,
    @Query() query: CoordinatesDto,
    @CurrentActor() actor?: Actor,
  ) {
    return this.home.skill(params.id, query, actor?.sub);
  }

  @Get('nearby/users')
  @UseGuards(OptionalJwtGuard)
  nearbyUsers(@Query() query: NearbyUsersDto, @CurrentActor() actor?: Actor) {
    return this.home.nearbyUsers(query, actor?.sub);
  }

  @Get('nearby/skills')
  @UseGuards(OptionalJwtGuard)
  nearbySkills(@Query() query: NearbySkillsDto, @CurrentActor() actor?: Actor) {
    return this.home.nearbySkills(query, actor?.sub);
  }

  @Get('cities/hot')
  hotCities() {
    return this.home.hotCities();
  }

  @Put('me/location')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  location(@Body() body: LocationDto, @CurrentActor() actor: Actor) {
    return this.home.saveLocation(actor.sub, body);
  }

  @Get('search')
  @UseGuards(OptionalJwtGuard)
  search(@Query() query: SearchDto, @CurrentActor() actor?: Actor) {
    return this.home.search(query, actor?.sub);
  }
}
