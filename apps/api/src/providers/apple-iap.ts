import {
  AppStoreServerAPIClient,
  Environment,
  InAppOwnershipType,
  NotificationTypeV2,
  SignedDataVerifier,
  Type,
  type JWSTransactionDecodedPayload,
} from '@apple/app-store-server-library';
import { requiredEnv } from '../common/env';
import { hashField } from '../common/field-crypto';
import { ApiError } from '../common/http';
import type { AppleIapProvider, AppleNotice, ApplePurchase } from './social.providers';

function environment() {
  const value = requiredEnv('APPLE_IAP_ENVIRONMENT');
  if (value === 'production') return Environment.PRODUCTION;
  if (value === 'sandbox') return Environment.SANDBOX;
  throw new Error('Invalid APPLE_IAP_ENVIRONMENT');
}

function configure() {
  const env = environment();
  const bundleId = requiredEnv('APPLE_IAP_BUNDLE_ID');
  const appId =
    env === Environment.PRODUCTION ? Number(requiredEnv('APPLE_IAP_APPLE_ID')) : undefined;
  const roots = requiredEnv('APPLE_IAP_ROOT_CERTIFICATES')
    .split(',')
    .map((value) => Buffer.from(value.trim(), 'base64'));
  if (
    !roots.length ||
    roots.some((root) => root.length < 256) ||
    (appId !== undefined && (!Number.isSafeInteger(appId) || appId <= 0))
  )
    throw new Error('Invalid Apple IAP certificate or app configuration');
  return {
    verifier: new SignedDataVerifier(roots, true, env, bundleId, appId),
    api: new AppStoreServerAPIClient(
      requiredEnv('APPLE_IAP_API_PRIVATE_KEY'),
      requiredEnv('APPLE_IAP_API_KEY_ID'),
      requiredEnv('APPLE_IAP_ISSUER_ID'),
      bundleId,
      env,
    ),
    environment: env,
  };
}

type AppleConfiguration = {
  verifier: Pick<SignedDataVerifier, 'verifyAndDecodeTransaction' | 'verifyAndDecodeNotification'>;
  api: Pick<AppStoreServerAPIClient, 'getTransactionInfo' | 'getNotificationHistory'>;
  environment: Environment;
};

export function appleAccountToken(userId: string) {
  const value = hashField('apple-iap-account', userId).slice(0, 32);
  const variant = ((Number.parseInt(value[16], 16) & 3) | 8).toString(16);
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-4${value.slice(13, 16)}-${variant}${value.slice(17, 20)}-${value.slice(20)}`;
}

function appleDate(value: unknown) {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > Date.now() + 366 * 86400000 * 10
  )
    throw new Error('Invalid Apple transaction date');
  return new Date(value);
}

function transactionId(value: string | undefined) {
  if (!value || !/^\d{1,32}$/.test(value)) throw new Error('Invalid Apple transaction identifier');
  return value;
}

export class AppStoreIap implements AppleIapProvider {
  constructor(private readonly config: AppleConfiguration = configure()) {}

  async verify(signed: string, userId: string): Promise<ApplePurchase> {
    try {
      const submitted = /^\d{1,32}$/.test(signed)
        ? signed
        : transactionId(
            (await this.config.verifier.verifyAndDecodeTransaction(signed)).transactionId,
          );
      const info = await this.config.api.getTransactionInfo(submitted);
      if (!info.signedTransactionInfo) throw new Error('No signed Apple transaction');
      const current = await this.config.verifier.verifyAndDecodeTransaction(
        info.signedTransactionInfo,
      );
      if (current.transactionId !== submitted) throw new Error('Unexpected Apple transaction');
      return this.boundPurchase(current, userId);
    } catch {
      throw new ApiError(40101, 'Apple 交易无法验证');
    }
  }

  async notice(signed: string): Promise<AppleNotice> {
    try {
      const notice = await this.config.verifier.verifyAndDecodeNotification(signed);
      if (notice.notificationType === NotificationTypeV2.TEST)
        return { refund: false, transactionId: '' };
      const types = [
        NotificationTypeV2.REFUND,
        NotificationTypeV2.REVOKE,
        NotificationTypeV2.DID_RENEW,
      ];
      if (!types.some((type) => type === notice.notificationType))
        return { refund: false, transactionId: '' };
      const jws = notice.data?.signedTransactionInfo;
      if (!jws) throw new Error('Missing signed transaction');
      const transaction = await this.config.verifier.verifyAndDecodeTransaction(jws);
      if (transaction.environment !== this.config.environment)
        throw new Error('Unexpected Apple environment');
      const id = transactionId(transaction.transactionId);
      if (notice.notificationType === NotificationTypeV2.DID_RENEW)
        return { refund: false, transactionId: id, renewal: transaction };
      return { refund: true, transactionId: id };
    } catch {
      throw new ApiError(40101, 'Apple 回调签名无效');
    }
  }

  boundPurchase(transaction: JWSTransactionDecodedPayload, userId: string): ApplePurchase {
    const { productId, appAccountToken, environment: env } = transaction;
    const expiresAt =
      transaction.expiresDate === undefined ? null : appleDate(transaction.expiresDate);
    const types = new Set<string>([
      Type.CONSUMABLE,
      Type.AUTO_RENEWABLE_SUBSCRIPTION,
      Type.NON_RENEWING_SUBSCRIPTION,
    ]);
    if (
      env !== this.config.environment ||
      appAccountToken?.toLowerCase() !== appleAccountToken(userId) ||
      !productId ||
      !/^[a-zA-Z0-9_.-]{1,128}$/.test(productId) ||
      transaction.inAppOwnershipType !== InAppOwnershipType.PURCHASED ||
      transaction.quantity !== 1 ||
      !transaction.type ||
      !types.has(transaction.type) ||
      (transaction.type !== Type.CONSUMABLE && !expiresAt)
    )
      throw new Error('Apple purchase does not match this account');
    return {
      transactionId: transactionId(transaction.transactionId),
      productId,
      originalId: transactionId(transaction.originalTransactionId),
      expiresAt,
      purchasedAt: appleDate(transaction.purchaseDate),
      refunded: transaction.revocationDate !== undefined,
    };
  }

  async recentNotices(from: Date, to: Date) {
    const payloads: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await this.config.api.getNotificationHistory(cursor, {
        startDate: +from,
        endDate: +to,
      });
      for (const row of page.notificationHistory ?? []) {
        if (row.signedPayload) payloads.push(row.signedPayload);
      }
      cursor = page.hasMore ? (page.paginationToken ?? null) : null;
      if ((page.hasMore && !cursor) || payloads.length > 10000)
        throw new Error('Invalid Apple notice pagination');
    } while (cursor);
    return payloads;
  }
}
