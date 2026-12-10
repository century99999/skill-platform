import { createHash, createHmac, randomUUID } from 'node:crypto';
import { requiredEnv } from '../common/env';
import { ApiError } from '../common/http';
import type { StorageProvider, UploadPurpose } from './storage.provider';
import { TencentApi, type TencentCredentials, tencentCredentials } from './tencent-api';

const uploadSeconds = 900;
const readSeconds = 300;
const maxImageBytes = 10 * 1024 * 1024;
const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const objectPath = /^\/uploads\/[1-9]\d{0,18}\/[a-f0-9-]{36}\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,159}$/;

type CosSettings = {
  region: string;
  publicBucket: string;
  privateBucket: string;
};

function settings(): CosSettings {
  return {
    region: requiredEnv('COS_REGION'),
    publicBucket: requiredEnv('COS_PUBLIC_BUCKET'),
    privateBucket: requiredEnv('COS_PRIVATE_BUCKET'),
  };
}

type StsResult = {
  Credentials?: { TmpSecretId?: string; TmpSecretKey?: string; Token?: string };
  ExpiredTime?: number;
};

type CosMethod = 'get' | 'head' | 'put';

export function cosAuthorization(
  url: URL,
  method: CosMethod,
  credentials: TencentCredentials,
  start: number,
  end: number,
) {
  const time = `${start};${end}`;
  const signKey = createHmac('sha1', credentials.key).update(time).digest('hex');
  const http = `${method}\n${url.pathname}\n\nhost=${url.host}\n`;
  const httpHash = createHash('sha1').update(http).digest('hex');
  const signature = createHmac('sha1', signKey)
    .update(`sha1\n${time}\n${httpHash}\n`)
    .digest('hex');
  return {
    'q-sign-algorithm': 'sha1',
    'q-ak': credentials.id,
    'q-sign-time': time,
    'q-key-time': time,
    'q-header-list': 'host',
    'q-url-param-list': '',
    'q-signature': signature,
  };
}

export class CosStorage implements StorageProvider {
  private readonly appId: string;

  constructor(
    private readonly config: CosSettings = settings(),
    private readonly credentials: TencentCredentials = tencentCredentials(),
    private readonly transport: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    const { region, publicBucket, privateBucket } = config;
    const bucketPattern = /^[a-z0-9][a-z0-9-]{0,49}-(\d{5,20})$/;
    const appId = publicBucket.match(bucketPattern)?.[1];
    if (
      !appId ||
      privateBucket.match(bucketPattern)?.[1] !== appId ||
      publicBucket === privateBucket
    )
      throw new Error(
        'COS_PUBLIC_BUCKET and COS_PRIVATE_BUCKET must be distinct COS buckets with the same AppID',
      );
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(region)) throw new Error('Invalid COS_REGION');
    this.appId = appId;
  }

  async issueUploadCredentials(userId: string, purpose: UploadPurpose = 'public') {
    if (!/^[1-9]\d{0,18}$/.test(userId)) throw new ApiError(40001, '用户编号无效');
    const bucket = this.bucket(purpose);
    const prefix = `uploads/${userId}/${randomUUID()}/`;
    const policy = {
      version: '2.0',
      statement: [
        {
          effect: 'allow',
          action: ['name/cos:PutObject'],
          resource: [`qcs::cos:${this.config.region}:uid/${this.appId}:${bucket}/${prefix}*`],
        },
      ],
    };

    try {
      const sts = new TencentApi(this.credentials, this.transport, this.now);
      const result = await sts.call<StsResult>({
        service: 'sts',
        action: 'GetFederationToken',
        version: '2018-08-13',
        region: this.config.region,
        body: {
          Name: 'upload',
          Policy: encodeURIComponent(JSON.stringify(policy)),
          DurationSeconds: uploadSeconds,
        },
      });
      const { TmpSecretId, TmpSecretKey, Token } = result.Credentials ?? {};
      const expiry = result.ExpiredTime ?? 0;
      const now = this.seconds();
      if (
        typeof TmpSecretId !== 'string' ||
        !TmpSecretId ||
        typeof TmpSecretKey !== 'string' ||
        !TmpSecretKey ||
        typeof Token !== 'string' ||
        !Token ||
        !Number.isSafeInteger(expiry) ||
        expiry <= now ||
        expiry > now + uploadSeconds
      )
        throw new Error('Invalid COS STS response');
      return {
        endpoint: this.origin(bucket),
        bucket,
        region: this.config.region,
        prefix,
        access_key_id: TmpSecretId,
        secret_access_key: TmpSecretKey,
        session_token: Token,
        expires_at: new Date(expiry * 1000),
        url_style: 'virtual_host' as const,
      };
    } catch {
      throw new ApiError(50000, '上传凭证暂不可用');
    }
  }

  async checkImage(userId: string, source: string, purpose: UploadPurpose = 'public') {
    const url = this.parse(source, purpose, userId);
    let response: Response;
    try {
      response = await this.transport(this.sign(url, 'head'), {
        method: 'HEAD',
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
      });
    } catch {
      throw new ApiError(50000, '图片存储服务暂不可用');
    }
    if (response.status === 404) throw new ApiError(40001, '待审核图片不存在');
    if (!response.ok) throw new ApiError(50000, '图片存储服务暂不可用');
    const bytes = Number(response.headers.get('content-length'));
    if (
      !Number.isSafeInteger(bytes) ||
      bytes <= 0 ||
      bytes > maxImageBytes ||
      !imageTypes.includes(response.headers.get('content-type') ?? '')
    )
      throw new ApiError(40001, '图片格式或大小无效');
    return this.sign(url, 'get');
  }

  privateReadUrl(source: string) {
    try {
      return this.sign(this.parse(source, 'qualification'), 'get');
    } catch (error) {
      if (error instanceof ApiError) return null;
      throw error;
    }
  }

  async saveIdentityPhoto(verificationId: string, image: Buffer) {
    if (
      !/^[1-9]\d{0,18}$/.test(verificationId) ||
      image.length === 0 ||
      image.length > maxImageBytes
    )
      throw new ApiError(50000, '人脸核验照片无效');
    const url = new URL(
      `/identity/${verificationId}/face.jpg`,
      this.origin(this.config.privateBucket),
    );
    try {
      const response = await this.transport(this.sign(url, 'put'), {
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg' },
        body: new Uint8Array(image),
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) throw new Error('Unexpected COS upload response');
      return url.href;
    } catch {
      throw new ApiError(50000, '人脸核验照片暂无法保存');
    }
  }

  private bucket(purpose: UploadPurpose) {
    return purpose === 'qualification' ? this.config.privateBucket : this.config.publicBucket;
  }

  private origin(bucket: string) {
    return `https://${bucket}.cos.${this.config.region}.myqcloud.com`;
  }

  private parse(source: string, purpose: UploadPurpose, userId?: string) {
    const url = URL.parse(source);
    if (
      !url ||
      url.origin !== this.origin(this.bucket(purpose)) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !objectPath.test(url.pathname) ||
      (userId !== undefined && !url.pathname.startsWith(`/uploads/${userId}/`))
    ) {
      throw new ApiError(40302, '只能访问指定存储空间内的图片');
    }
    return url;
  }

  private seconds() {
    return Math.floor(this.now() / 1000);
  }

  private sign(url: URL, method: CosMethod) {
    const start = this.seconds();
    const authorization = cosAuthorization(
      url,
      method,
      this.credentials,
      start,
      start + readSeconds,
    );
    const signed = new URL(url);
    signed.search = new URLSearchParams(authorization).toString();
    return signed.href;
  }
}
