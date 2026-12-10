import { IsEntityId } from '../../../common/entity-id';
import { IntersectionType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CoordinatesDto, PageDto, serviceModes, type ServiceMode } from '../home.dto';
import { OptionalPointDto } from '../orders/order.dto';
import type { PaymentChannel } from '../../../providers/payment.provider';

export class PublishDemandDto extends OptionalPointDto {
  @IsInt()
  @Min(1)
  @Max(2147483647)
  category_id!: number;
  @IsString()
  @Length(1, 100)
  theme!: string;
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
  @IsOptional()
  @IsIn([0, 1, 2])
  gender_pref?: number;
  @IsOptional()
  @IsBoolean()
  is_anonymous?: boolean;
  @IsIn(serviceModes)
  service_mode!: ServiceMode;
  @IsISO8601({ strict: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:?\d{2})$/i)
  meeting_time!: string;
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;
  @IsOptional()
  @Matches(/^\d{6}$/)
  city_code?: string;
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  budget!: number;
  @IsOptional()
  @IsIn(['wechat', 'alipay', 'balance'])
  channel?: PaymentChannel;
}

export class DemandPageDto extends IntersectionType(PageDto, CoordinatesDto) {
  @IsOptional()
  @IsIn(['nearby', 'city', 'mine'])
  scope?: 'nearby' | 'city' | 'mine';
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
  @IsNumber()
  @Min(0.1)
  @Max(200)
  radius_km?: number;
}

export class ApplyDemandDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  message?: string;
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  quote?: number;
}

export class ChooseDemandDto {
  @IsEntityId()
  application_id!: string;
}
