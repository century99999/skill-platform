import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { httpUrl } from '../account/account.dto';
import { serviceModes, type ServiceMode } from '../home/home.dto';

class SkillMediaDto {
  @IsIn(['image', 'video'])
  media_type!: 'image' | 'video';

  @IsUrl(httpUrl)
  @MaxLength(2048)
  url!: string;
}

export class SaveSkillDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  category_id!: number;

  @IsString()
  @Length(1, 80)
  title!: string;

  @IsString()
  @Length(1, 2000)
  description!: string;

  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  price!: number;

  @IsIn(['hour', 'session', 'day'])
  price_unit!: 'hour' | 'session' | 'day';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsIn(serviceModes, { each: true })
  service_modes!: ServiceMode[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  service_radius_km?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(9)
  @ValidateNested({ each: true })
  @Type(() => SkillMediaDto)
  media?: SkillMediaDto[];
}

export class ReviewSkillDto {
  @IsIn(['pass', 'block'])
  decision!: 'pass' | 'block';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
