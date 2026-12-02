import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/http';
import { verifyMockSignature } from '../common/provider-signature';
import { providerMode } from './account.providers';

export type ApplePurchase = {
  transactionId: string;
  productId: string;
  originalId: string | null;
  expiresAt: Date | null;
};
type AppleNotice = { transactionId: string; refund: boolean };

export interface AppleIapProvider {
  verify(signed: string, userId: string): Promise<ApplePurchase>;
  notice(signed: string, raw: Buffer, signature: string): Promise<AppleNotice>;
}

function mockJson(signed: string): Record<string, unknown> {
  try {
    const obj: unknown = JSON.parse(signed);
    return obj && typeof obj === 'object' && !Array.isArray(obj)
      ? (obj as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function optionalIdentifier(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) {
    throw new ApiError(40001, '交易标识无效');
  }
  return value;
}

class MockAppleIap implements AppleIapProvider {
  async verify(signed: string) {
    const value = mockJson(signed);
    const transactionId =
      optionalIdentifier(value.transaction_id) ??
      `mock-${createHash('sha256').update(signed).digest('hex')}`;
    const productId = optionalIdentifier(value.product_id) ?? 'com.skillplatform.coin.60';
    const originalId = optionalIdentifier(value.original_transaction_id);
    return { transactionId, productId, originalId, expiresAt: null };
  }

  async notice(signed: string, raw: Buffer, signature: string) {
    verifyMockSignature('MOCK_APPLE_WEBHOOK_SECRET', raw, signature);
    const value = mockJson(signed);
    const transactionId = optionalIdentifier(value.transaction_id);
    if (!transactionId || typeof value.notification_type !== 'string')
      throw new ApiError(40001, 'Apple 回调格式无效');
    return { transactionId, refund: ['REFUND', 'REVOKE'].includes(value.notification_type) };
  }
}

class RealAppleIap implements AppleIapProvider {
  async verify(): Promise<ApplePurchase> {
    throw new ApiError(50000, 'Apple 内购服务未配置');
  }
  async notice(): Promise<AppleNotice> {
    throw new ApiError(50000, 'Apple 内购服务未配置');
  }
}

export interface ImProvider {
  sign(userId: string): Promise<{ user_sig: string; expires_in: number }>;
  verifyCallback(raw: Buffer, signature: string): Promise<void>;
}

class MockIm implements ImProvider {
  async sign(_userId: string) {
    return { user_sig: `mock-${randomUUID()}`, expires_in: 3600 };
  }
  async verifyCallback(raw: Buffer, signature: string) {
    verifyMockSignature('MOCK_IM_WEBHOOK_SECRET', raw, signature);
  }
}

class RealIm implements ImProvider {
  async sign(): Promise<never> {
    throw new ApiError(50000, 'IM 服务未配置');
  }
  async verifyCallback(): Promise<void> {
    throw new ApiError(50000, 'IM 服务未配置');
  }
}

@Injectable()
export class SocialProviders {
  readonly apple: AppleIapProvider =
    providerMode('APPLE_IAP_PROVIDER', 'real', 'apple') === 'mock'
      ? new MockAppleIap()
      : new RealAppleIap();
  readonly im: ImProvider =
    providerMode('IM_PROVIDER', 'real', 'tencent', 'netease') === 'mock'
      ? new MockIm()
      : new RealIm();
}
