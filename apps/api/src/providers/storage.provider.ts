import { randomUUID } from 'node:crypto';
import {
  CreateBucketCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';
import { Injectable } from '@nestjs/common';
import { requiredEnv } from '../common/env';
import { ApiError } from '../common/http';
import { providerMode } from './account.providers';
import { CosStorage } from './cos-storage';

const uploadDuration = 900;
const maxImageBytes = 10 * 1024 * 1024;
const permittedImageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export type UploadPurpose = 'public' | 'qualification';

type UploadCredentials = {
  endpoint: string;
  bucket: string;
  region: string;
  prefix: string;
  access_key_id: string;
  secret_access_key: string;
  session_token: string;
  expires_at: Date;
  url_style: 'path_style' | 'virtual_host';
};

export interface StorageProvider {
  issueUploadCredentials(userId: string, purpose?: UploadPurpose): Promise<UploadCredentials>;
  checkImage(userId: string, url: string, purpose?: UploadPurpose): Promise<string>;
  privateReadUrl(url: string): string | null;
}

function statusCode(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
}

class MinioStorageProvider implements StorageProvider {
  private readonly endpoint = new URL(requiredEnv('STORAGE_ENDPOINT'));
  private readonly bucket = requiredEnv('STORAGE_BUCKET');
  private readonly region = requiredEnv('STORAGE_REGION');
  private readonly options = {
    endpoint: this.endpoint.origin,
    region: this.region,
    credentials: {
      accessKeyId: requiredEnv('MINIO_ROOT_USER'),
      secretAccessKey: requiredEnv('MINIO_ROOT_PASSWORD'),
    },
    maxAttempts: 2,
  };
  private readonly s3 = new S3Client({ ...this.options, forcePathStyle: true });
  private readonly sts = new STSClient(this.options);
  private bucketReady?: Promise<void>;

  async issueUploadCredentials(userId: string) {
    this.bucketReady ??= this.ensureBucket().catch((error: unknown) => {
      this.bucketReady = undefined;
      throw error;
    });
    await this.bucketReady;
    const prefix = `uploads/${userId}/${randomUUID()}/`;
    const result = await this.sts.send(
      new AssumeRoleCommand({
        RoleArn: 'arn:aws:iam::000000000000:role/skill-platform-upload',
        RoleSessionName: `upload-${userId}`,
        DurationSeconds: uploadDuration,
        Policy: JSON.stringify({
          Version: '2012-10-17',
          Statement: [
            {
              Effect: 'Allow',
              Action: ['s3:PutObject'],
              Resource: `arn:aws:s3:::${this.bucket}/${prefix}*`,
            },
          ],
        }),
      }),
      { abortSignal: AbortSignal.timeout(7000) },
    );
    const credentials = result.Credentials;
    if (
      !credentials?.AccessKeyId ||
      !credentials.SecretAccessKey ||
      !credentials.SessionToken ||
      !credentials.Expiration
    ) {
      throw new ApiError(50000, '上传凭证暂不可用');
    }
    return {
      endpoint: this.endpoint.origin,
      bucket: this.bucket,
      region: this.region,
      prefix,
      access_key_id: credentials.AccessKeyId,
      secret_access_key: credentials.SecretAccessKey,
      session_token: credentials.SessionToken,
      expires_at: credentials.Expiration,
      url_style: 'path_style' as const,
    };
  }

  async checkImage(userId: string, source: string) {
    const url = new URL(source);
    const key = url.pathname.slice(this.bucket.length + 2);
    const requiredPrefix = `/${this.bucket}/uploads/${userId}/`;
    const prefixLength = `uploads/${userId}/`.length;
    if (
      url.origin !== this.endpoint.origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !url.pathname.startsWith(requiredPrefix) ||
      !/^[a-f0-9-]{36}\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,159}$/.test(key.slice(prefixLength))
    ) {
      throw new ApiError(40302, '只能审核本人上传的图片');
    }

    try {
      const result = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }), {
        abortSignal: AbortSignal.timeout(7000),
      });
      if (
        !result.ContentLength ||
        result.ContentLength > maxImageBytes ||
        !permittedImageTypes.includes(result.ContentType ?? '')
      ) {
        throw new ApiError(40001, '图片格式或大小无效');
      }
    } catch (error) {
      if (statusCode(error) === 404) throw new ApiError(40001, '待审核图片不存在');
      throw error;
    }
    return url.href;
  }

  privateReadUrl(url: string) {
    return url;
  }

  private async ensureBucket() {
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }), {
        abortSignal: AbortSignal.timeout(7000),
      });
    } catch (error) {
      if (statusCode(error) !== 404) throw error;
      try {
        await this.s3.send(new CreateBucketCommand({ Bucket: this.bucket }), {
          abortSignal: AbortSignal.timeout(7000),
        });
      } catch (createError) {
        if ((createError as { name?: string }).name !== 'BucketAlreadyOwnedByYou')
          throw createError;
      }
    }
  }
}

@Injectable()
export class Storage {
  private readonly provider: StorageProvider =
    providerMode('STORAGE_PROVIDER', 'cloud') === 'mock'
      ? new MinioStorageProvider()
      : new CosStorage();

  issueUploadCredentials(userId: string, purpose?: UploadPurpose) {
    return this.provider.issueUploadCredentials(userId, purpose);
  }

  checkImage(userId: string, url: string, purpose?: UploadPurpose) {
    return this.provider.checkImage(userId, url, purpose);
  }

  async checkQualification(userId: string, url: string) {
    if (this.provider instanceof CosStorage)
      await this.provider.checkImage(userId, url, 'qualification');
  }

  saveIdentityPhoto(verificationId: string, image: Buffer) {
    if (!(this.provider instanceof CosStorage)) throw new ApiError(50000, '未配置人脸照片私有存储');
    return this.provider.saveIdentityPhoto(verificationId, image);
  }

  privateReadUrl(url: string) {
    return this.provider.privateReadUrl(url);
  }
}
