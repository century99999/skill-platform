import { randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../common/http';

export type OAuthProviderName = 'wechat' | 'apple';

export interface SmsProvider {
  createCode(): string;
  send(phone: string, code: string): Promise<void>;
}

export interface OAuthProvider {
  identify(provider: OAuthProviderName, proof: string): Promise<string>;
}

export interface DeviceRiskProvider {
  verify(token: string | undefined): Promise<void>;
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

class TencentSmsProvider implements SmsProvider {
  createCode() {
    return randomInt(100000, 1000000).toString();
  }

  async send() {
    throw new ApiError(50000, '短信服务未配置');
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

class RealOAuthProvider implements OAuthProvider {
  async identify(): Promise<string> {
    throw new ApiError(50000, '第三方登录服务未配置');
  }
}

class MockDeviceRiskProvider implements DeviceRiskProvider {
  async verify(token: string | undefined) {
    if (token && token !== 'mock-safe') {
      throw new ApiError(40302, '设备校验失败');
    }
  }
}

class TencentDeviceRiskProvider implements DeviceRiskProvider {
  async verify() {
    throw new ApiError(50000, '设备风控服务未配置');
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
      : new RealOAuthProvider();

  readonly deviceRisk: DeviceRiskProvider =
    providerMode('DEVICE_RISK_PROVIDER', 'tencent') === 'mock'
      ? new MockDeviceRiskProvider()
      : new TencentDeviceRiskProvider();
}
