import { IsEntityId } from '../../../common/entity-id';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { PageDto } from '../../home/home.dto';

export class CoinProductsDto {
  @IsOptional()
  @IsIn(['ios', 'android'])
  platform?: 'ios' | 'android';
}

export class AppleVerifyDto {
  @IsString()
  @Length(1, 32768)
  signed_transaction!: string;
}

export class AppleNoticeDto {
  @IsString()
  @Length(1, 131072)
  signedPayload!: string;
}

export class CouponPageDto extends PageDto {
  @IsOptional()
  @IsIn(['unused', 'locked', 'used', 'expired'])
  status?: 'unused' | 'locked' | 'used' | 'expired';
}

export class AvailableCouponsDto extends PageDto {
  @IsEntityId()
  skill_id!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  amount!: number;
}
