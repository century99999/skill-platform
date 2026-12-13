import { randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../common/http';
import { requiredEnv } from '../common/env';
import { LiveOAuthProvider } from './oauth-live';
import { TencentApi } from './tencent-api';

export type OAuthProviderName = 'wechat' | 'apple';

export interface SmsProvider {
  createCode(): string;
  send(phone: string, code: string): Promise<void>;
}

export interface OAuthProvider {
  identify(provider: OAuthProviderName, proof: string, expectedNonce?: string): Promise<string>;
}

export interface DeviceRiskProvider {
  verify(token: string | undefined, ip: string): Promise<void>;
}

class MockSmsProvider implements SmsProvider {
  private readonly logger = new Logger(MockSmsProvider.name);

  createCode() {
    return '123456';
  }

  async send(phone: string, code: string) {
    this.logger.log(`开发验证码：${phone.slice(0, 3)}****${phone.slice(-4)} ${code}`);
  }
}

type SmsSettings = { region: string; appId: string; signName: string; templateId: string };

function smsSettings(): SmsSettings {
  return {
    region: requiredEnv('TENCENT_SMS_REGION'),
    appId: requiredEnv('TENCENT_SMS_SDK_APP_ID'),
    signName: requiredEnv('TENCENT_SMS_SIGN_NAME'),
    templateId: requiredEnv('TENCENT_SMS_TEMPLATE_ID'),
  };
}

export class TencentSmsProvider implements SmsProvider {
  constructor(
    private readonly config = smsSettings(),
    private readonly api = new TencentApi(),
  ) {}

  createCode() {
    return randomInt(100000, 1000000).toString();
  }

  async send(phone: string, code: string) {
    try {
      const number = `+86${phone}`;
      const { SendStatusSet: statuses } = await this.api.call<{
        SendStatusSet?: Array<{ Code?: string; PhoneNumber?: string }>;
      }>({
        service: 'sms',
        action: 'SendSms',
        version: '2021-01-11',
        region: this.config.region,
        body: {
          PhoneNumberSet: [number],
          SmsSdkAppId: this.config.appId,
          SignName: this.config.signName,
          TemplateId: this.config.templateId,
          TemplateParamSet: [code],
        },
      });
      if (
        !Array.isArray(statuses) ||
        statuses.length !== 1 ||
        statuses[0]?.Code !== 'Ok' ||
        statuses[0].PhoneNumber !== number
      )
        throw new Error('Unexpected SMS response');
    } catch {
      throw new ApiError(50000, '验证码暂时发送失败，请稍后重试');
    }
  }
}

class MockOAuthProvider implements OAuthProvider {
  async identify(_provider: OAuthProviderName, proof: string) {
    if (!proof.trim() || proof.startsWith('invalid:')) {
      throw new ApiError(40101, '第三方登录凭证无效');
    }
    return proof;
  }
}

class MockDeviceRiskProvider implements DeviceRiskProvider {
  async verify(token: string | undefined) {
    if (token && token !== 'mock-safe') {
      throw new ApiError(40303, '设备校验失败');
    }
  }
}

export class TencentDeviceRiskProvider implements DeviceRiskProvider {
  constructor(
    private readonly appId = requiredEnv('TENCENT_CAPTCHA_APP_ID'),
    private readonly appSecret = requiredEnv('TENCENT_CAPTCHA_APP_SECRET'),
    private readonly api = new TencentApi(),
  ) {}

  async verify(token: string | undefined, ip: string) {
    const match = token && /^([A-Za-z0-9_-]{10,1024})\.([A-Za-z0-9_-]{1,128})$/.exec(token);
    if (!match || match[1].startsWith('trerror')) throw new ApiError(40303, '请先完成安全验证');
    let result: { CaptchaCode?: number };
    try {
      result = await this.api.call({
        service: 'captcha',
        action: 'DescribeCaptchaResult',
        version: '2019-07-22',
        body: {
          CaptchaType: 9,
          Ticket: match[1],
          Randstr: match[2],
          UserIp: ip.replace(/^::ffff:/, ''),
          CaptchaAppId: Number(this.appId),
          AppSecretKey: this.appSecret,
        },
      });
    } catch {
      throw new ApiError(50000, '安全验证暂不可用');
    }
    if (result.CaptchaCode !== 1) throw new ApiError(40303, '验证已失效，请重新完成安全验证');
  }
}

export function providerMode(name: string, ...real: string[]): 'mock' | 'real' {
  const mode = process.env[name] ?? 'mock';
  if (real.includes(mode)) return 'real';
  if (mode === 'mock' && ['development', 'test'].includes(process.env.NODE_ENV ?? ''))
    return 'mock';
  throw new Error(`Invalid or unsafe provider mode for ${name}`);
}

@Injectable()
export class AccountProviders {
  readonly sms: SmsProvider =
    providerMode('SMS_PROVIDER', 'tencent') === 'mock'
      ? new MockSmsProvider()
      : new TencentSmsProvider();

  readonly oauth: OAuthProvider =
    providerMode('OAUTH_PROVIDER', 'real') === 'mock'
      ? new MockOAuthProvider()
      : new LiveOAuthProvider();

  readonly deviceRisk: DeviceRiskProvider =
    providerMode('DEVICE_RISK_PROVIDER', 'tencent') === 'mock'
      ? new MockDeviceRiskProvider()
      : new TencentDeviceRiskProvider();
}
