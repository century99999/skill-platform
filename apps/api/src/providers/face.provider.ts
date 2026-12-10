import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/http';
import { providerMode } from './account.providers';
import { TencentFaceVerification } from './tencent-face';

type FaceVendor = 'tencent_faceid' | 'aliyun_cloudauth';
export type FaceResult =
  | { status: 'pending' }
  | { status: 'passed'; livenessScore?: string; photo?: Buffer }
  | { status: 'failed'; reason: string };

export interface FaceVerifyProvider {
  readonly vendor: FaceVendor;
  start(input: {
    realName: string;
    idCard: string;
  }): Promise<{ bizToken: string; launchUrl?: string; callbackState?: string }>;
  queryResult(input: { bizToken: string; realName: string; idCard: string }): Promise<FaceResult>;
  verifyCallback(body: Buffer, signature: string): Promise<void>;
  verifyRedirect?(state: unknown): string;
}

class MockFaceVerifyProvider implements FaceVerifyProvider {
  readonly vendor = 'tencent_faceid';

  async start() {
    return { bizToken: `mock_${randomBytes(24).toString('base64url')}` };
  }

  async queryResult(input: { bizToken: string; realName: string }): Promise<FaceResult> {
    if (!/^mock_[A-Za-z0-9_-]{32}$/.test(input.bizToken) || input.realName.includes('失败')) {
      return { status: 'failed', reason: '核验未通过' };
    }
    return { status: 'passed', livenessScore: '98.00' };
  }

  async verifyCallback(body: Buffer, signature: string) {
    const secret = process.env.FACE_CALLBACK_SECRET;
    if (!secret || !/^[0-9a-f]{64}$/i.test(secret) || !/^[0-9a-f]{64}$/i.test(signature)) {
      throw new ApiError(40101, '人脸回调签名无效');
    }
    const expected = createHmac('sha256', Buffer.from(secret, 'hex')).update(body).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
      throw new ApiError(40101, '人脸回调签名无效');
    }
  }
}

class CloudFaceVerifyProvider implements FaceVerifyProvider {
  constructor(readonly vendor: FaceVendor) {}

  async start(): Promise<{ bizToken: string }> {
    throw new ApiError(50000, '人脸核验服务未配置');
  }

  async queryResult(): Promise<FaceResult> {
    throw new ApiError(50000, '人脸核验服务未配置');
  }

  async verifyCallback(): Promise<void> {
    throw new ApiError(50000, '人脸核验服务未配置');
  }
}

@Injectable()
export class FaceVerification {
  readonly provider: FaceVerifyProvider =
    providerMode('FACE_VERIFY_PROVIDER', 'tencent', 'aliyun') === 'mock'
      ? new MockFaceVerifyProvider()
      : process.env.FACE_VERIFY_PROVIDER === 'aliyun'
        ? new CloudFaceVerifyProvider('aliyun_cloudauth')
        : new TencentFaceVerification();
}
