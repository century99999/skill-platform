import { IsEntityId } from '../../../common/entity-id';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { httpUrl } from '../../account/account.dto';
import { PageDto, serviceModes, type ServiceMode } from '../home.dto';
import type { PaymentChannel } from '../../../providers/payment.provider';

export class OptionalPointDto {
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng?: number;
}

export class OrderQuoteDto extends OptionalPointDto {
  @IsEntityId()
  skill_id!: string;

  @IsInt()
  @Min(1)
  @Max(100)
  quantity!: number;

  @IsIn(serviceModes)
  service_mode!: ServiceMode;

  @IsISO8601({ strict: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:?\d{2})$/i)
  service_start_at!: string;

  @IsOptional()
  @MaxLength(500)
  @IsString()
  service_address?: string;

  @IsOptional()
  @IsEntityId()
  coupon_id?: string;
}

export class DigitalDto {
  @IsIn(['coin', 'vip']) kind!: 'coin' | 'vip';
  @IsIn(['wechat', 'alipay']) channel!: 'wechat' | 'alipay';
  @IsInt() @Min(1) @Max(2147483647) product_id!: number;
}

export class PayOrderDto {
  @IsIn(['balance', 'wechat', 'alipay'])
  channel!: PaymentChannel;
}

export class PaymentNoticeDto {
  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  payment_no!: string;

  @Matches(/^[A-Za-z0-9_.-]{1,128}$/)
  trade_no!: string;
}

export class PaymentChannelDto {
  @IsIn(['wechat', 'alipay'])
  channel!: 'wechat' | 'alipay';
}

export const orderStatuses = [
  'pending_payment',
  'paid',
  'accepted',
  'in_service',
  'pending_confirm',
  'completed',
  'cancelled',
  'refunding',
  'refunded',
  'disputed',
] as const;
export type OrderStatus = (typeof orderStatuses)[number];

export class OrderPageDto extends PageDto {
  @IsOptional()
  @IsIn(['buyer', 'expert'])
  role?: 'buyer' | 'expert';

  @IsOptional()
  @IsIn(orderStatuses)
  status?: OrderStatus;
}

export class CancelOrderDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class DisputeDto {
  @IsString()
  @Length(1, 1000)
  reason!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(9)
  @IsUrl(httpUrl, { each: true })
  @MaxLength(2048, { each: true })
  evidence?: string[];
}

export class ReviewDto {
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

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

  @IsOptional()
  @IsBoolean()
  is_anonymous?: boolean;
}

export class ReplyDto {
  @IsString()
  @Length(1, 1000)
  content!: string;
}

export class SosDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,128}$/)
  order_no!: string;

  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;
}
