import { IsEntityId } from '../../common/entity-id';
import {
  IsArray,
  IsBoolean,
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
  ArrayMaxSize,
} from 'class-validator';
import { httpUrl } from '../account/account.dto';

export class ProfilePatchDto {
  @IsOptional()
  @IsString()
  @Length(1, 40)
  nickname?: string;

  @IsOptional()
  @IsUrl(httpUrl)
  @MaxLength(1000)
  avatar_url?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  bio?: string | null;
}

export class ReportDto {
  @IsIn(['user', 'skill', 'demand', 'video', 'comment', 'message'])
  target_type!: 'user' | 'skill' | 'demand' | 'video' | 'comment' | 'message';

  @IsEntityId()
  target_id!: string;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  reason_id!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  content?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(9)
  @IsUrl(httpUrl, { each: true })
  @MaxLength(2048, { each: true })
  images?: string[];
}

export class SettingsDto {
  @IsOptional() @IsBoolean() notify_order?: boolean;
  @IsOptional() @IsBoolean() notify_message?: boolean;
  @IsOptional() @IsBoolean() notify_interaction?: boolean;
  @IsOptional() @IsBoolean() notify_marketing?: boolean;
  @IsOptional() @IsBoolean() hide_from_nearby?: boolean;
  @IsOptional() @IsBoolean() hide_visit_trace?: boolean;
  @IsOptional() @IsBoolean() allow_stranger_msg?: boolean;
  @IsOptional() @IsBoolean() record_profile_visits?: boolean;
}

export class ContactPatchDto {
  @IsBoolean()
  is_open!: boolean;

  @IsOptional()
  @Matches(/^[A-Za-z0-9_][A-Za-z0-9_.-]{1,63}$/)
  wechat?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  unlock_price?: number;
}

export class ImCallbackDto {
  @IsEntityId()
  from_id!: string;

  @IsEntityId()
  to_id!: string;

  @IsString()
  @Length(1, 3000)
  text!: string;
}
