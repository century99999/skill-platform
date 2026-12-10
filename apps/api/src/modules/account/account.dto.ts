import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

export const smsScenes = ['login', 'register', 'reset', 'change_phone', 'delete'] as const;
export type SmsScene = (typeof smsScenes)[number];
const mobile = /^1[3-9][0-9]{9}$/;
const code = /^[0-9]{6}$/;
const opaque = /^[A-Za-z0-9_-]{43}$/;
export const httpUrl = { protocols: ['http', 'https'], require_protocol: true, require_tld: false };

class PhoneDto {
  @Matches(mobile)
  phone!: string;
}

export class SendSmsDto extends PhoneDto {
  @IsIn(smsScenes)
  scene!: SmsScene;
}

export class SmsLoginDto extends PhoneDto {
  @Matches(code)
  code!: string;
}

export class PasswordLoginDto extends PhoneDto {
  @IsString()
  @Length(1, 72)
  password!: string;
}

class OAuthBindDto {
  @IsOptional()
  @Matches(opaque)
  bind_token?: string;

  @IsOptional()
  @Matches(mobile)
  phone?: string;

  @IsOptional()
  @Matches(code)
  sms_code?: string;
}

export class WechatLoginDto extends OAuthBindDto {
  @IsOptional()
  @IsString()
  @Length(1, 2048)
  code?: string;
}

export class AppleLoginDto extends OAuthBindDto {
  @IsOptional()
  @IsString()
  @Length(1, 4096)
  identity_token?: string;

  @IsOptional()
  @Matches(/^[a-f0-9]{64}$/)
  nonce?: string;
}

export class RefreshDto {
  @Matches(opaque)
  refresh_token!: string;
}

export class InitProfileDto {
  @IsString()
  @Length(1, 30)
  nickname!: string;

  @IsInt()
  @IsIn([0, 1, 2])
  gender!: number;

  @IsOptional()
  @IsUrl(httpUrl)
  @MaxLength(1024)
  avatar_url?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  birthday?: string;
}

export class ChangePasswordDto {
  @Matches(code)
  code!: string;

  @IsString()
  @Length(8, 72)
  new_password!: string;
}

export class ResetPasswordDto extends ChangePasswordDto {
  @Matches(mobile)
  phone!: string;
}

export class ChangePhoneDto {
  @Matches(code)
  old_code!: string;

  @Matches(mobile)
  new_phone!: string;

  @Matches(code)
  new_code!: string;
}

export class DeleteAccountDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @Matches(code)
  code!: string;
}
