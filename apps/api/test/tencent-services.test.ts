import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { TencentApi } = load(
  '../dist/providers/tencent-api.js',
) as typeof import('../src/providers/tencent-api');
const { TencentDeviceRiskProvider, TencentSmsProvider } = load(
  '../dist/providers/account.providers.js',
) as typeof import('../src/providers/account.providers');
const { TencentContentAuditProvider } = load(
  '../dist/providers/content-audit.provider.js',
) as typeof import('../src/providers/content-audit.provider');
const { TencentFaceVerification } = load(
  '../dist/providers/tencent-face.js',
) as typeof import('../src/providers/tencent-face');
const { TencentMapProvider } = load(
  '../dist/providers/map.provider.js',
) as typeof import('../src/providers/map.provider');
const { drivingMeters } = load(
  '../dist/modules/home/geo.js',
) as typeof import('../src/modules/home/geo');

const cloud = (transport: typeof fetch) =>
  new TencentApi({ id: 'fixture-id', key: 'fixture-key' }, transport);
const phone = '13800138000';

// https://cloud.tencent.com/document/product/382/55981
const smsResponse = {
  Response: {
    SendStatusSet: [
      {
        SerialNo: '5000:1045710669157053657849499619',
        PhoneNumber: `+86${phone}`,
        Fee: 1,
        SessionContext: '',
        Code: 'Ok',
        Message: 'send success',
        IsoCode: 'CN',
      },
    ],
  },
};

describe('Tencent SMS', () => {
  it('sends a configured template and parses SendSms status for the requested number', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json(smsResponse));
    const sms = new TencentSmsProvider(
      {
        region: 'ap-guangzhou',
        appId: 'fixture-app',
        signName: '测试签名',
        templateId: 'test-template',
      },
      cloud(transport),
    );
    await expect(sms.send(phone, '123456')).resolves.toBeUndefined();
    const [url, request] = transport.mock.calls[0]!;
    expect(url).toBe('https://sms.tencentcloudapi.com/');
    expect(JSON.parse(String(request?.body))).toEqual({
      PhoneNumberSet: [`+86${phone}`],
      SmsSdkAppId: 'fixture-app',
      SignName: '测试签名',
      TemplateId: 'test-template',
      TemplateParamSet: ['123456'],
    });
  });

  it('reports transport, provider and per-recipient failures with a friendly error', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          Response: {
            SendStatusSet: [
              { Code: 'FailedOperation.TemplateIncorrectOrUnapproved', Message: phone },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          Response: { Error: { Code: 'AuthFailure.SignatureFailure', Message: phone } },
        }),
      )
      .mockRejectedValueOnce(new Error(phone));
    const sms = new TencentSmsProvider(
      {
        region: 'ap-guangzhou',
        appId: 'fixture-app',
        signName: '测试签名',
        templateId: 'test-template',
      },
      cloud(transport),
    );
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(sms.send(phone, '123456')).rejects.toMatchObject({
        message: '验证码暂时发送失败，请稍后重试',
      });
    }
  });
});

describe('Tencent TMS and IMS', () => {
  it('encodes text and maps Block from the TMS document and Review from the IMS document', async () => {
    const transport = vi
      .fn<typeof fetch>()
      // https://cloud.tencent.com/document/api/1124/51860
      .mockResolvedValueOnce(
        Response.json({
          Response: {
            RequestId: 'be7474bf-bcc6-4f4b-a081-80ac687c040e',
            Suggestion: 'Block',
            Label: 'Abuse',
          },
        }),
      )
      // https://cloud.tencent.com/document/product/1125/53273
      .mockResolvedValueOnce(Response.json({ Response: { Suggestion: 'Review' } }))
      .mockResolvedValueOnce(Response.json({ Response: { Suggestion: 'Pass' } }))
      .mockResolvedValueOnce(Response.json({ Response: { Suggestion: 'Unknown' } }));
    const audit = new TencentContentAuditProvider(
      {
        region: 'ap-guangzhou',
        textPolicy: 'text-policy',
        imagePolicy: 'image-policy',
      },
      cloud(transport),
    );
    const url = 'https://cmstest-123.cos.ap-guangzhou.myqcloud.com/image.jpg';
    await expect(audit.audit('text', '内容测试')).resolves.toBe('block');
    await expect(audit.audit('image', url)).resolves.toBe('review');
    await expect(audit.audit('image', url)).resolves.toBe('pass');
    await expect(audit.audit('image', url)).rejects.toThrow('内容审核服务暂不可用');
    expect(transport.mock.calls[0]?.[0]).toBe('https://tms.tencentcloudapi.com/');
    expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toEqual({
      Content: Buffer.from('内容测试').toString('base64'),
      BizType: 'text-policy',
    });
    expect(transport.mock.calls[1]?.[0]).toBe('https://ims.tencentcloudapi.com/');
    expect(JSON.parse(String(transport.mock.calls[1]?.[1]?.body))).toEqual({
      FileUrl: url,
      BizType: 'image-policy',
    });
  });
});

describe('Tencent FaceID', () => {
  const token = 'CE661F1A-0F1E-45BD-BE13-34C05CEA7681';
  const settings = {
    ruleId: '5',
    redirect: new URL('https://api.example.invalid/api/v1/identity/face/redirect'),
    callbackKey: Buffer.alloc(32, 3),
  };
  const input = { bizToken: token, realName: '测试', idCard: 'fixture-card' };

  it('binds vendor H5 redirects to a verified state', async () => {
    // https://cloud.tencent.com/document/product/1007/31816
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        Response: { BizToken: token, Url: `https://faceid.qq.com?token=${token}` },
      }),
    );
    const face = new TencentFaceVerification(settings, cloud(transport));
    const launch = await face.start(input);
    expect(launch.bizToken).toBe(token);
    const payload = JSON.parse(String(transport.mock.calls[0]?.[1]?.body)) as {
      RedirectUrl: string;
    };
    const state = new URL(payload.RedirectUrl).searchParams.get('state')!;
    expect(face.verifyRedirect(state)).toBe(launch.callbackState);
    expect(() =>
      face.verifyRedirect(`${state.slice(0, -1)}${state.endsWith('a') ? 'b' : 'a'}`),
    ).toThrow('人脸回跳签名无效');
  });

  it('only accepts the matching successful result from GetDetectInfoEnhanced', async () => {
    // https://cloud.tencent.com/document/api/1007/41957
    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const vendor = {
      Text: { ErrCode: 0, Name: input.realName, IdCard: input.idCard },
      BestFrame: { BestFrame: photo.toString('base64') },
    };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ Response: { Text: { ErrCode: null } } }))
      .mockResolvedValueOnce(
        Response.json({ Response: { ...vendor, Text: { ...vendor.Text, IdCard: 'other' } } }),
      )
      .mockResolvedValueOnce(Response.json({ Response: vendor }));
    const face = new TencentFaceVerification(settings, cloud(transport));
    await expect(face.queryResult(input)).resolves.toEqual({ status: 'pending' });
    await expect(face.queryResult(input)).resolves.toMatchObject({ status: 'failed' });
    await expect(face.queryResult(input)).resolves.toEqual({ status: 'passed', photo });
    expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toEqual({
      BizToken: token,
      RuleId: '5',
      InfoType: '13',
    });
  });
});

describe('Tencent driving distance', () => {
  it('uses route distance and falls back on provider, transport and malformed responses', async () => {
    // https://github.com/Tencent/tencentmap-webservice-skill/blob/main/references/api-direction.md
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ status: 0, message: 'query ok', result: { routes: [{ distance: 3319 }] } }),
      )
      .mockResolvedValueOnce(Response.json({ status: 120, message: 'request limited' }))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(Response.json({ status: 0, result: { routes: [] } }));
    const map = new TencentMapProvider('fixture-key', transport);
    const from = { lat: 39.984, lng: 116.307 };
    const to = { lat: 39.991, lng: 116.327 };
    await expect(map.getDrivingMeters(from, to)).resolves.toEqual({
      meters: 3319,
      fallback: false,
    });
    const url = new URL(String(transport.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/ws/direction/v1/driving/');
    expect(url.searchParams.get('from')).toBe('39.984,116.307');
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(map.getDrivingMeters(from, to)).resolves.toEqual({
        meters: drivingMeters(from, to),
        fallback: true,
      });
    }
  });
});

// https://cloud.tencent.com/document/api/1110/36926
it('requires a ticket and accepts only CaptchaCode 1 after expiry', async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ Response: { CaptchaCode: 8, CaptchaMsg: 'ticket expired' } }),
    )
    .mockResolvedValueOnce(
      Response.json({ Response: { CaptchaCode: 1, CaptchaMsg: 'OK', EvilLevel: 0 } }),
    );
  const risk = new TencentDeviceRiskProvider('123456789', 'fixture', cloud(send));
  await expect(risk.verify(undefined, '::1')).rejects.toMatchObject({ code: 40303 });
  expect(send).not.toHaveBeenCalled();
  await expect(risk.verify('tr03XaCUZPAlPdIMqv17.abc1', '::1')).rejects.toMatchObject({
    code: 40303,
  });
  await risk.verify('tr03XaCUZPAlPdIMqv18.abc2', '::ffff:127.0.0.1');
  expect(JSON.parse(send.mock.calls[1][1].body)).toMatchObject({
    CaptchaType: 9,
    Ticket: 'tr03XaCUZPAlPdIMqv18',
    Randstr: 'abc2',
    UserIp: '127.0.0.1',
  });
});
