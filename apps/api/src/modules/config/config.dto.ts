import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { UploadPurpose } from '../../providers/storage.provider';
import { httpUrl } from '../account/account.dto';

const bannerPositions = ['home_top', 'discover_top', 'popup'] as const;
export type BannerPosition = (typeof bannerPositions)[number];
export const agreementTypes = ['user', 'privacy', 'expert', 'coin'] as const;
export type AgreementType = (typeof agreementTypes)[number];
const platforms = ['ios', 'android'] as const;
const imageUse = [
  'avatar',
  'skill',
  'demand',
  'certification',
  'feedback',
  'report',
  'review',
  'video',
] as const;

export class BannersDto {
  @IsOptional()
  @IsIn(bannerPositions)
  position?: BannerPosition;

  @IsOptional()
  @Matches(/^\d{6}$/)
  city_code?: string;
}

export class AppVersionDto {
  @IsIn(platforms)
  platform!: (typeof platforms)[number];

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  build!: number;
}

export class UploadCredentialsDto {
  @IsOptional()
  @IsIn(['public', 'qualification'])
  purpose?: UploadPurpose;
}

export class UploadAuditDto {
  @IsIn(imageUse)
  biz_type!: (typeof imageUse)[number];

  @IsUrl(httpUrl)
  @MaxLength(2048)
  url!: string;
}

export class FeedbackDto {
  @IsString()
  @Length(1, 40)
  category!: string;

  @IsString()
  @Length(1, 2000)
  content!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(9)
  @IsUrl(httpUrl, { each: true })
  @MaxLength(2048, { each: true })
  images?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(160)
  contact?: string;
}

export class AgreementDto {
  @IsIn(agreementTypes)
  type!: AgreementType;
}
