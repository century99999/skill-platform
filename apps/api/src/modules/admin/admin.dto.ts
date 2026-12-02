import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PageDto } from '../home/home.dto';

export class AdminListDto extends PageDto {
  @IsOptional()
  @IsString()
  @MaxLength(32)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;
}

export class AdminModerationDto {
  @IsIn(['pass', 'block'])
  decision!: 'pass' | 'block';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AdminBanDto {
  @IsBoolean()
  banned!: boolean;
}

export class AdminDisputeDto {
  @IsIn(['refund', 'release', 'partial'])
  outcome!: 'refund' | 'release' | 'partial';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  refund_amount?: number;

  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class AdminWithdrawalDto {
  @IsIn(['approved', 'rejected', 'paying', 'succeeded', 'failed'])
  status!: 'approved' | 'rejected' | 'paying' | 'succeeded' | 'failed';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AdminReportDto {
  @IsIn(['valid', 'invalid'])
  status!: 'valid' | 'invalid';

  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class AdminCatalogDto {
  @IsObject()
  values!: Record<string, unknown>;
}
