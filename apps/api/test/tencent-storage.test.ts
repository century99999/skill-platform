import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { CosStorage } = load(
  '../dist/providers/cos-storage.js',
) as typeof import('../src/providers/cos-storage');
const { TencentApi, TencentApiError } = load(
  '../dist/providers/tencent-api.js',
) as typeof import('../src/providers/tencent-api');

const credentials = { id: 'fixture-id', key: 'fixture-secret' };
const now = () => (1686719217 - 900) * 1000;
const config = {
  region: 'ap-beijing',
  publicBucket: 'examples-public-1250000000',
  privateBucket: 'examples-private-1250000000',
};

// STS GetFederationToken output example:
// https://cloud.tencent.com/document/api/1312/48195
const stsResponse = {
  Response: {
    Credentials: { Token: 'kTRt***', TmpSecretId: 'AKID***', TmpSecretKey: 'Eo28***' },
    Expiration: '2023-06-14T05:06:57Z',
    ExpiredTime: 1686719217,
    RequestId: '59a5e07e-4147-4d2e-a808-dca76ac5b3fd',
  },
};

describe('Tencent Cloud TC3 requests', () => {
  it('signs the documented UTF-8 CVM example with fixture credentials', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ Response: {} }));
    const api = new TencentApi(credentials, transport, () => 1551113065_000);
    await api.call({
      service: 'cvm',
      action: 'DescribeInstances',
      version: '2017-03-12',
      region: 'ap-guangzhou',
      body: { Limit: 1, Filters: [{ Name: 'instance-name', Values: ['未命名'] }] },
    });
    // https://intl.cloud.tencent.com/zh/document/product/598/32226
    expect(transport).toHaveBeenCalledWith(
      'https://cvm.tencentcloudapi.com/',
      expect.objectContaining({
        body: '{"Limit":1,"Filters":[{"Name":"instance-name","Values":["未命名"]}]}',
        redirect: 'error',
        headers: expect.objectContaining({
          'X-TC-Timestamp': '1551113065',
          Authorization:
            'TC3-HMAC-SHA256 Credential=fixture-id/2019-02-25/cvm/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=697bb85a6b172a22061b3a9cd8f1ecd1dc9982be32cb2ed93fcb36798a9ddd32',
        }),
      }),
    );
  });

  it('uses the error code and discards the upstream error message', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        Response: { Error: { Code: 'InvalidParameter', Message: 'private vendor detail' } },
      }),
    );
    const api = new TencentApi(credentials, transport, now);
    const rejection = api.call({
      service: 'sts',
      action: 'GetFederationToken',
      version: '2018-08-13',
      body: {},
    });
    await expect(rejection).rejects.toBeInstanceOf(TencentApiError);
    await expect(rejection).rejects.toMatchObject({
      code: 'InvalidParameter',
      message: 'Tencent Cloud API request failed',
    });
  });
});

describe('Tencent COS', () => {
  it('parses the example and limits private upload credentials to one 15-minute prefix', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json(stsResponse));
    const cos = new CosStorage(config, credentials, transport, now);
    const result = await cos.issueUploadCredentials('42', 'qualification');
    const [endpoint, request] = transport.mock.calls[0]!;
    expect(endpoint).toBe('https://sts.tencentcloudapi.com/');
    const params = JSON.parse(String(request?.body)) as { DurationSeconds: number; Policy: string };
    expect(params.DurationSeconds).toBe(900);
    expect(JSON.parse(decodeURIComponent(params.Policy))).toEqual({
      version: '2.0',
      statement: [
        {
          effect: 'allow',
          action: ['name/cos:PutObject'],
          resource: [
            `qcs::cos:${config.region}:uid/1250000000:${config.privateBucket}/${result.prefix}*`,
          ],
        },
      ],
    });
    expect(result).toEqual({
      endpoint: `https://${config.privateBucket}.cos.ap-beijing.myqcloud.com`,
      bucket: config.privateBucket,
      region: config.region,
      prefix: expect.stringMatching(/^uploads\/42\/[a-f0-9-]{36}\/$/),
      access_key_id: 'AKID***',
      secret_access_key: 'Eo28***',
      session_token: 'kTRt***',
      expires_at: new Date(stsResponse.Response.Expiration),
      url_style: 'virtual_host',
    });
    transport.mockResolvedValueOnce(
      Response.json({
        Response: { ...stsResponse.Response, ExpiredTime: stsResponse.Response.ExpiredTime + 1 },
      }),
    );
    await expect(cos.issueUploadCredentials('42')).rejects.toThrow('上传凭证暂不可用');
  });

  it('signs private HEAD and GET separately and rejects foreign uploads without contacting COS', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '123' },
      }),
    );
    const cos = new CosStorage(config, credentials, transport, now);
    const source = `https://${config.privateBucket}.cos.ap-beijing.myqcloud.com/uploads/42/00000000-0000-0000-0000-000000000000/proof.jpg`;
    await expect(cos.checkImage('43', source, 'qualification')).rejects.toThrow(
      '只能访问指定存储空间内的图片',
    );
    await expect(cos.checkImage('42', source)).rejects.toThrow('只能访问指定存储空间内的图片');
    await expect(cos.checkImage('42', `${source}?next=1`, 'qualification')).rejects.toThrow(
      '只能访问指定存储空间内的图片',
    );
    expect(transport).not.toHaveBeenCalled();

    const signed = await cos.checkImage('42', source, 'qualification');
    const [headUrl, request] = transport.mock.calls[0]!;
    expect(request).toMatchObject({ method: 'HEAD', redirect: 'error' });
    expect(signed).toBe(cos.privateReadUrl(source));
    const params = new URL(signed).searchParams;
    expect(params.get('q-sign-time')).toBe('1686718317;1686718617');
    expect(params.get('q-signature')).toMatch(/^[a-f0-9]{40}$/);
    expect(params.get('q-signature')).not.toBe(
      new URL(String(headUrl)).searchParams.get('q-signature'),
    );
    expect(cos.privateReadUrl('https://example.invalid/proof.jpg')).toBeNull();
  });

  it('rejects unsupported files and missing objects', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, { headers: { 'Content-Type': 'text/html', 'Content-Length': '123' } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const cos = new CosStorage(config, credentials, transport, now);
    const source = `https://${config.publicBucket}.cos.ap-beijing.myqcloud.com/uploads/42/00000000-0000-0000-0000-000000000000/fake.jpg`;
    await expect(cos.checkImage('42', source)).rejects.toThrow('图片格式或大小无效');
    await expect(cos.checkImage('42', source)).rejects.toThrow('待审核图片不存在');
  });
});
