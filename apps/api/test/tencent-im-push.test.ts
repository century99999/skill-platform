import { createHash, createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { inflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { JPushProvider, pushAlias } = load(
  '../dist/providers/push.provider.js',
) as typeof import('../src/providers/push.provider');
const { TencentIm, beforeSend, afterSend } = load(
  '../dist/providers/tencent-im.js',
) as typeof import('../src/providers/tencent-im');

const appId = '1400000000';
const token = 'fixture-callback-token';
const key = 'fixture-signing-key';
const now = 1669872112;

describe('Tencent IM', () => {
  it('binds the UserSig and its lifetime to the requested account', async () => {
    const provider = new TencentIm(appId, key, token, () => now * 1000);
    const { user_sig: encoded, expires_in: ttl, sdk_app_id: sdkAppId } = await provider.sign('42');
    const wire = encoded.replaceAll('*', '+').replaceAll('-', '/').replaceAll('_', '=');
    const fields = JSON.parse(inflateSync(Buffer.from(wire, 'base64')).toString()) as Record<
      string,
      unknown
    >;
    // https://github.com/Tencent-RTC/tls-sig-api-v2-python/blob/main/TLSSigAPIv2.py
    const input = `TLS.identifier:42\nTLS.sdkappid:${appId}\nTLS.time:${now}\nTLS.expire:3600\n`;
    expect(fields).toEqual({
      'TLS.ver': '2.0',
      'TLS.identifier': '42',
      'TLS.sdkappid': Number(appId),
      'TLS.time': now,
      'TLS.expire': 3600,
      'TLS.sig': createHmac('sha256', key).update(input).digest('base64'),
    });
    expect(ttl).toBe(3600);
    expect(sdkAppId).toBe(Number(appId));
  });

  it('parses vendor callback fields only after checking timestamp, app ID and signature', () => {
    const provider = new TencentIm(appId, key, token, () => now * 1000);
    // https://cloud.tencent.com/document/product/269/1632
    const send = {
      CallbackCommand: beforeSend,
      From_Account: '42',
      To_Account: '43',
      MsgBody: [{ MsgType: 'TIMTextElem', MsgContent: { Text: '你好' } }],
    };
    const query = {
      SdkAppid: appId,
      CallbackCommand: beforeSend,
      RequestTime: String(now),
      Sign: createHash('sha256')
        .update(token + now)
        .digest('hex'),
    };
    expect(provider.readTencentCallback(query, send)).toEqual({
      type: 'before',
      from_id: '42',
      to_id: '43',
      text: '你好',
    });
    expect(() => provider.readTencentCallback({ ...query, SdkAppid: '1400000001' }, send)).toThrow(
      '签名无效',
    );
    expect(() => provider.readTencentCallback({ ...query, Sign: '0'.repeat(64) }, send)).toThrow(
      '签名无效',
    );
    const expired = now - 61;
    expect(() =>
      provider.readTencentCallback(
        {
          ...query,
          RequestTime: String(expired),
          Sign: createHash('sha256')
            .update(token + expired)
            .digest('hex'),
        },
        send,
      ),
    ).toThrow('签名无效');
    expect(() =>
      provider.readTencentCallback(query, { ...send, MsgBody: [{ MsgType: 'TIMImageElem' }] }),
    ).toThrow('缺少图片原图');
    // https://cloud.tencent.com/document/product/269/2720
    const image =
      'https://1234-5678187359-1253735226.cos.ap-shanghai.myqcloud.com/abc123/photo.jpg';
    const picture = (URL: string) =>
      provider.readTencentCallback(query, {
        ...send,
        MsgBody: [
          {
            MsgType: 'TIMImageElem',
            MsgContent: {
              UUID: '1853095',
              ImageInfoArray: [{ Type: 1, Size: 1853095, Width: 2448, Height: 3264, URL }],
            },
          },
        ],
      });
    expect(picture(image)).toMatchObject({ type: 'before', image });
    expect(() => picture('https://outside.invalid/foo')).toThrow('图片地址无效');
    // https://cloud.tencent.com/document/product/269/2716
    expect(
      provider.readTencentCallback(
        { ...query, CallbackCommand: afterSend },
        {
          ...send,
          CallbackCommand: afterSend,
          MsgKey: '48374_2837546_1557481126',
          SendMsgResult: 0,
        },
      ),
    ).toMatchObject({ type: 'after', key: '48374_2837546_1557481126', sent: true });
  });
});

describe('JPush', () => {
  it('requests a retry ID and sends only a generic notification to the derived alias', async () => {
    // https://docs.jiguang.cn/jpush/server/push/rest_api_v3_push_advanced
    const cid = 'fixture-app-128eeb45-471c-49f3-b442-a05c20c9ed56';
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ cidlist: [cid] }))
      .mockResolvedValueOnce(Response.json({ sendno: '17', msg_id: '1828256757' }))
      .mockResolvedValueOnce(Response.json({ error: { code: 1011 } }, { status: 400 }));
    const provider = new JPushProvider(
      {
        appKey: 'fixture-app',
        masterSecret: 'fixture-secret',
        apnsProduction: false,
        supportAliases: ['fixture-operator'],
      },
      transport,
    );
    expect(await provider.allocateId()).toBe(cid);
    expect(transport.mock.calls[0]?.[0]).toBe('https://api.jpush.cn/v3/push/cid?count=1');
    expect(await provider.deliver('message', '42', cid)).toBe('sent');
    const [url, call] = transport.mock.calls[1]!;
    expect(url).toBe('https://api.jpush.cn/v3/push');
    expect(call?.headers).toMatchObject({
      Authorization: `Basic ${Buffer.from('fixture-app:fixture-secret').toString('base64')}`,
    });
    expect(JSON.parse(String(call?.body))).toMatchObject({
      cid,
      platform: ['android', 'ios'],
      audience: { alias: [pushAlias('42')] },
      notification: {
        android: { alert: '收到一条站内消息', extras: { type: 'message' } },
        ios: { alert: '收到一条站内消息', extras: { type: 'message' } },
      },
      options: {
        apns_production: false,
        third_party_channel: { huawei: { distribution: 'first_ospush' } },
      },
    });
    expect(await provider.deliver('message', '42', cid)).toBe('skipped');
  });
});
