import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { requiredEnv, secret } from '../common/env';
import { ApiError } from '../common/http';
import type { FaceVerifyProvider, FaceResult } from './face.provider';
import { TencentApi, TencentApiError } from './tencent-api';

type FaceSettings = { ruleId: string; redirect: URL; callbackKey: Buffer };

function settings(): FaceSettings {
  const redirect = URL.parse(requiredEnv('TENCENT_FACE_REDIRECT_URL'));
  if (
    !redirect ||
    redirect.protocol !== 'https:' ||
    redirect.username ||
    redirect.password ||
    redirect.search ||
    redirect.hash ||
    !redirect.pathname.endsWith('/identity/face/redirect')
  )
    throw new Error('Invalid TENCENT_FACE_REDIRECT_URL');
  return {
    ruleId: requiredEnv('TENCENT_FACE_RULE_ID'),
    redirect,
    callbackKey: secret('FACE_CALLBACK_SECRET'),
  };
}

const tokenPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const launchHosts = new Set(['faceid.qq.com', 'open.faceid.qq.com', 'open.weixin.qq.com']);
const service = 'faceid';
const version = '2018-03-01';

type FaceResponse = {
  IsVerifyIntention?: boolean;
  Text?: { ErrCode?: number | null; Name?: string; IdCard?: string };
  BestFrame?: { BestFrame?: string };
};

export class TencentFaceVerification implements FaceVerifyProvider {
  readonly vendor = 'tencent_faceid';

  constructor(
    private readonly config = settings(),
    private readonly api = new TencentApi(),
  ) {}

  async start(input: { realName: string; idCard: string }) {
    const state = randomBytes(24).toString('base64url');
    const redirect = new URL(this.config.redirect);
    redirect.searchParams.set('state', `${state}.${this.sign(state)}`);
    try {
      const result = await this.api.call<{ BizToken?: string; Url?: string }>({
        service,
        action: 'DetectAuth',
        version,
        body: {
          RuleId: this.config.ruleId,
          Name: input.realName,
          IdCard: input.idCard,
          RedirectUrl: redirect.href,
        },
      });
      const launch = URL.parse(result.Url ?? '');
      if (
        !result.BizToken ||
        !tokenPattern.test(result.BizToken) ||
        !launch ||
        launch.protocol !== 'https:' ||
        !launchHosts.has(launch.host) ||
        launch.username ||
        launch.password
      )
        throw new Error('Invalid FaceID launch response');
      return { bizToken: result.BizToken, launchUrl: launch.href, callbackState: state };
    } catch {
      throw new ApiError(50000, '暂时无法发起人脸核验，请稍后重试');
    }
  }

  async queryResult(input: {
    bizToken: string;
    realName: string;
    idCard: string;
  }): Promise<FaceResult> {
    try {
      const result = await this.api.call<FaceResponse>({
        service,
        action: 'GetDetectInfoEnhanced',
        version,
        body: { BizToken: input.bizToken, RuleId: this.config.ruleId, InfoType: '13' },
      });
      if (!result.Text || result.Text.ErrCode === null) return { status: 'pending' };
      if (!Number.isInteger(result.Text.ErrCode) || result.IsVerifyIntention === true)
        throw new Error('Unsupported FaceID result');
      if (result.Text.ErrCode !== 0) return { status: 'pending' };
      if (result.Text.Name !== input.realName || result.Text.IdCard !== input.idCard)
        return { status: 'failed', reason: '核验资料不匹配' };
      const frame = result.BestFrame?.BestFrame;
      if (!frame || frame.length > 14 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(frame))
        throw new Error('Invalid FaceID image');
      const photo = Buffer.from(frame, 'base64');
      if (photo[0] !== 0xff || photo[1] !== 0xd8 || photo[2] !== 0xff)
        throw new Error('Invalid FaceID image format');
      return { status: 'passed', photo };
    } catch (error) {
      if (
        error instanceof TencentApiError &&
        error.code === 'InvalidParameterValue.BizTokenExpired'
      )
        return { status: 'failed', reason: '核验已过期，请重新开始' };
      throw new ApiError(50000, '暂时无法查询人脸核验，请稍后重试');
    }
  }

  async verifyCallback(body: Buffer, signature: string) {
    if (
      !/^[0-9a-f]{64}$/i.test(signature) ||
      !timingSafeEqual(
        Buffer.from(signature, 'hex'),
        createHmac('sha256', this.config.callbackKey).update(body).digest(),
      )
    )
      throw new ApiError(40101, '人脸回调签名无效');
  }

  verifyRedirect(state: unknown) {
    const match = typeof state === 'string' && /^([\w-]{32})\.([a-f0-9]{64})$/.exec(state);
    if (
      !match ||
      !timingSafeEqual(Buffer.from(match[2], 'hex'), Buffer.from(this.sign(match[1]), 'hex'))
    )
      throw new ApiError(40101, '人脸回跳签名无效');
    return match[1];
  }

  private sign(state: string) {
    return createHmac('sha256', this.config.callbackKey)
      .update(`face-redirect:${state}`)
      .digest('hex');
  }
}
