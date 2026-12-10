import { IsEntityId } from '../../common/entity-id';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const serviceModes = ['online', 'onsite', 'at_store'] as const;
export type ServiceMode = (typeof serviceModes)[number];
export const sortModes = ['recommend', 'distance', 'price', 'rating'] as const;

export class EntityIdDto {
  @IsEntityId()
  id!: string;
}

export class PageDto {
  @IsOptional()
  @MaxLength(2048)
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class CityDto {
  @IsOptional()
  @Matches(/^\d{6}$/)
  city_code?: string;
}

export class CoordinatesDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng?: number;
}

export class BrowseSkillsDto extends CoordinatesDto {
  @IsOptional()
  @MaxLength(2048)
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Matches(/^\d{6}$/)
  city_code?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  category_id?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([0, 1, 2])
  gender?: number;

  @IsOptional()
  @IsIn(serviceModes)
  service_mode?: ServiceMode;

  @IsOptional()
  @IsIn(sortModes)
  sort?: (typeof sortModes)[number];
}

export class NearbySkillsDto extends BrowseSkillsDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(200)
  radius_km?: number;
}

export class NearbyUsersDto extends NearbySkillsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(32767)
  level?: number;
}

export class SearchDto extends PageDto {
  @IsString()
  @Length(1, 80)
  q!: string;

  @IsIn(['user', 'skill', 'demand'])
  type!: 'user' | 'skill' | 'demand';
}

export class LocationDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;

  @Matches(/^\d{6}$/)
  city_code!: string;
}
