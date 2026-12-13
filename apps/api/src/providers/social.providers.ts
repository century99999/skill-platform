import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/http';
import { verifyMockSignature } from '../common/provider-signature';
import { providerMode } from './account.providers';
import type { JWSTransactionDecodedPayload } from '@apple/app-store-server-library';
import { AppStoreIap } from './apple-iap';
import { TencentIm } from './tencent-im';

export type ApplePurchase = {
  transactionId: string;
  productId: string;
  originalId: string | null;
  expiresAt: Date | null;
  purchasedAt?: Date;
  refunded?: boolean;
};
export type AppleNotice = {
  transactionId: string;
  refund: boolean;
  renewal?: JWSTransactionDecodedPayload;
};

export interface AppleIapProvider {
  verify(signed: string, userId: string): Promise<ApplePurchase>;
  notice(signed: string, raw: Buffer, signature: string): Promise<AppleNotice>;
  boundPurchase?(transaction: JWSTransactionDecodedPayload, userId: string): ApplePurchase;
  recentNotices?(from: Date, to: Date): Promise<string[]>;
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

export interface ImProvider {
  sign(userId: string): Promise<{ user_sig: string; expires_in: number; sdk_app_id?: number }>;
  verifyCallback(raw: Buffer, signature: string): Promise<void>;
  readTencentCallback?(
    query: Record<string, unknown>,
    body: unknown,
  ):
    | { type: 'before'; from_id: string; to_id: string; text: string; image?: string }
    | { type: 'after'; from_id: string; to_id: string; key: string; sent: boolean };
}

class MockIm implements ImProvider {
  async sign(_userId: string) {
    return { user_sig: `mock-${randomUUID()}`, expires_in: 3600 };
  }
  async verifyCallback(raw: Buffer, signature: string) {
    verifyMockSignature('MOCK_IM_WEBHOOK_SECRET', raw, signature);
  }
}

@Injectable()
export class SocialProviders {
  readonly apple: AppleIapProvider =
    providerMode('APPLE_IAP_PROVIDER', 'real', 'apple') === 'mock'
      ? new MockAppleIap()
      : new AppStoreIap();
  readonly im: ImProvider =
    providerMode('IM_PROVIDER', 'real', 'tencent') === 'mock' ? new MockIm() : new TencentIm();
}
