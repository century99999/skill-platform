import { IsIn, IsInt, IsObject, IsOptional, Max, Min } from 'class-validator';
import { PageDto } from '../../home/home.dto';

export class LedgerPageDto extends PageDto {
  @IsOptional()
  @IsIn(['balance', 'coin'])
  account?: 'balance' | 'coin';
}

export class WithdrawDto {
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  amount!: number;

  @IsIn(['wechat', 'alipay', 'bank'])
  channel!: 'wechat' | 'alipay' | 'bank';

  @IsObject()
  account_info!: Record<string, unknown>;
}
