import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { requiredEnv } from '../common/env';
import { ApiError } from '../common/http';
import type { ImProvider } from './social.providers';

export const beforeSend = 'C2C.CallbackBeforeSendMsg';
export const afterSend = 'C2C.CallbackAfterSendMsg';
const ttl = 3600;
const maxId = 9223372036854775807n;
type CallbackQuery = Record<string, unknown>;

function account(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= maxId;
}

export class TencentIm implements ImProvider {
  private readonly sdkAppId: number;

  constructor(
    sdkAppId = requiredEnv('TENCENT_IM_SDK_APP_ID'),
    private readonly signingKey = requiredEnv('TENCENT_IM_SIGNING_KEY'),
    private readonly callbackToken = requiredEnv('TENCENT_IM_CALLBACK_TOKEN'),
    private readonly now: () => number = Date.now,
  ) {
    if (!/^\d{8,12}$/.test(sdkAppId)) throw new Error('Invalid TENCENT_IM_SDK_APP_ID');
    this.sdkAppId = Number(sdkAppId);
  }

  async sign(userId: string) {
    if (!account(userId)) throw new ApiError(40001, '账号编号无效');
    const issued = Math.floor(this.now() / 1000);
    const fields = {
      'TLS.identifier': userId,
      'TLS.sdkappid': this.sdkAppId,
      'TLS.time': issued,
      'TLS.expire': ttl,
    };
    const message = Object.entries(fields)
      .map(([key, value]) => `${key}:${value}\n`)
      .join('');
    const signature = createHmac('sha256', this.signingKey).update(message).digest('base64');
    const compressed = deflateSync(
      JSON.stringify({ 'TLS.ver': '2.0', ...fields, 'TLS.sig': signature }),
    );
    return {
      user_sig: compressed
        .toString('base64')
        .replaceAll('+', '*')
        .replaceAll('/', '-')
        .replaceAll('=', '_'),
      expires_in: ttl,
      sdk_app_id: this.sdkAppId,
    };
  }

  async verifyCallback() {
    throw new ApiError(40101, 'IM 回调签名无效');
  }

  readTencentCallback(query: CallbackQuery, body: unknown) {
    const { SdkAppid, CallbackCommand, RequestTime, Sign } = query;
    if (
      SdkAppid !== String(this.sdkAppId) ||
      typeof RequestTime !== 'string' ||
      !/^\d{10}$/.test(RequestTime) ||
      Math.abs(Number(RequestTime) - Math.floor(this.now() / 1000)) > 60 ||
      typeof Sign !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(Sign)
    )
      throw new ApiError(40101, 'IM 回调签名无效');
    const expected = createHash('sha256')
      .update(this.callbackToken + RequestTime)
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(Sign, 'hex')))
      throw new ApiError(40101, 'IM 回调签名无效');

    const data = body as {
      CallbackCommand?: string;
      From_Account?: unknown;
      To_Account?: unknown;
      MsgBody?: Array<{
        MsgType?: string;
        MsgContent?: { Text?: unknown; ImageInfoArray?: Array<{ Type?: number; URL?: unknown }> };
      }>;
      SendMsgResult?: number;
      MsgKey?: string;
    } | null;
    if (
      (CallbackCommand !== beforeSend && CallbackCommand !== afterSend) ||
      data?.CallbackCommand !== CallbackCommand ||
      !account(data.From_Account) ||
      !account(data.To_Account) ||
      !Array.isArray(data.MsgBody) ||
      !data.MsgBody.length ||
      data.MsgBody.length > 10
    )
      throw new ApiError(40001, 'IM 回调格式无效');
    if (CallbackCommand === afterSend) {
      const key = data.MsgKey;
      if (
        typeof key !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(key) ||
        !Number.isInteger(data.SendMsgResult)
      )
        throw new ApiError(40001, 'IM 回调格式无效');
      return {
        type: 'after' as const,
        from_id: data.From_Account,
        to_id: data.To_Account,
        key,
        sent: data.SendMsgResult === 0,
      };
    }
    if (data.MsgBody.length === 1 && data.MsgBody[0].MsgType === 'TIMImageElem') {
      const images = data.MsgBody[0].MsgContent?.ImageInfoArray;
      const original = Array.isArray(images) && images.find((i) => i?.Type === 1)?.URL;
      if (typeof original !== 'string' || original.length > 4096 || !URL.canParse(original))
        throw new ApiError(46002, '缺少图片原图');
      const url = new URL(original);
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        !/(^|\.)(myqcloud\.com|qpic\.cn|qcloud\.com|imfile\.tencent-cloud\.com)$/.test(url.hostname)
      )
        throw new ApiError(46002, '图片地址无效');
      return {
        type: 'before' as const,
        from_id: data.From_Account,
        to_id: data.To_Account,
        text: '',
        image: original,
      };
    }
    const text = data.MsgBody.map((element) => {
      const value = element?.MsgContent?.Text;
      if (element?.MsgType !== 'TIMTextElem' || typeof value !== 'string')
        throw new ApiError(46002, '仅允许单张图片或文本消息');
      return value;
    }).join('\n');
    if (!text.trim() || text.length > 3000) throw new ApiError(40001, 'IM 消息长度无效');
    return { type: 'before' as const, from_id: data.From_Account, to_id: data.To_Account, text };
  }
}
