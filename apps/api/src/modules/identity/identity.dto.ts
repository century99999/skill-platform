import { IsIn, IsString, IsUrl, Length, Matches, MaxLength } from 'class-validator';
import { httpUrl } from '../account/account.dto';

export class FaceStartDto {
  @IsString()
  @Length(1, 40)
  real_name!: string;

  @Matches(/^[1-9][0-9]{16}[0-9Xx]$/)
  id_card!: string;
}

export class FaceFinishDto {
  @Matches(/^[A-Za-z0-9_.=+/-]{1,512}$/)
  biz_token!: string;
}

export class CertificationDto {
  @IsIn(['qualification'])
  cert_type!: 'qualification';

  @IsString()
  @Length(1, 80)
  title!: string;

  @IsUrl(httpUrl)
  @MaxLength(2048)
  proof_url!: string;
}
