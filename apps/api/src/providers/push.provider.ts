import { Injectable } from '@nestjs/common';
import type { Transaction } from 'kysely';
import type { DB } from '../common/database.generated';
import { requiredEnv } from '../common/env';
import { hashField } from '../common/field-crypto';
import { providerMode } from './account.providers';

export type PushKind = 'order' | 'demand_application' | 'message' | 'support_sos';

const headlines: Record<PushKind, string> = {
  order: '订单状态有更新',
  demand_application: '收到新的需求报名',
  message: '收到一条站内消息',
  support_sos: '收到新的线下服务求助',
};

export function pushAlias(userId: string) {
  return `u_${hashField('push-alias', userId).slice(0, 32)}`;
}

export async function enqueuePush(
  tx: Transaction<DB>,
  eventKey: string,
  userId: string | null,
  kind: PushKind,
) {
  if (process.env.PUSH_PROVIDER !== 'real') return;
  await tx
    .insertInto('push_outbox')
    .values({
      event_key: eventKey,
      user_id: userId,
      kind,
    })
    .onConflict((conflict) => conflict.column('event_key').doNothing())
    .execute();
}

type PushSettings = {
  appKey: string;
  masterSecret: string;
  apnsProduction: boolean;
  supportAliases: string[];
};

function settings(): PushSettings {
  const supportAliases = requiredEnv('JPUSH_SUPPORT_ALIASES')
    .split(',')
    .map((alias) => alias.trim());
  if (
    supportAliases.length > 100 ||
    supportAliases.some((alias) => !/^[A-Za-z0-9_-]{1,80}$/.test(alias))
  )
    throw new Error('Invalid JPUSH_SUPPORT_ALIASES');
  const production = requiredEnv('JPUSH_APNS_PRODUCTION');
  if (production !== 'true' && production !== 'false')
    throw new Error('Invalid JPUSH_APNS_PRODUCTION');
  return {
    appKey: requiredEnv('JPUSH_APP_KEY'),
    masterSecret: requiredEnv('JPUSH_MASTER_SECRET'),
    apnsProduction: production === 'true',
    supportAliases,
  };
}

export class JPushProvider {
  constructor(
    private readonly config = settings(),
    private readonly transport: typeof fetch = fetch,
  ) {}

  deviceSettings(userId: string) {
    return {
      alias: pushAlias(userId),
      app_key: this.config.appKey,
      apns_production: this.config.apnsProduction,
    };
  }

  async allocateId() {
    const response = await this.call('cid?count=1');
    const result = (await response.json()) as { cidlist?: string[] };
    const cid = result?.cidlist?.[0];
    if (typeof cid !== 'string' || !/^[A-Za-z0-9-]{20,100}$/.test(cid))
      throw new Error('JPush returned an invalid delivery ID');
    return cid;
  }

  async deliver(kind: PushKind, user: string | null, cid: string) {
    const alias = user === null ? this.config.supportAliases : [pushAlias(user)];
    const alert = headlines[kind];
    const response = await this.call('', {
      cid,
      platform: ['android', 'ios'],
      audience: { alias },
      notification: {
        android: { alert, extras: { type: kind } },
        ios: { alert, extras: { type: kind }, sound: 'default' },
      },
      options: {
        apns_production: this.config.apnsProduction,
        time_to_live: 3600,
        third_party_channel: Object.fromEntries(
          ['huawei', 'xiaomi', 'oppo', 'vivo', 'honor'].map((vendor) => [
            vendor,
            { distribution: 'first_ospush' },
          ]),
        ),
      },
    });
    const result = (await response.json()) as { msg_id?: string; error?: { code?: number } };
    if (result?.error?.code === 1011) return 'skipped';
    if (!response.ok || typeof result?.msg_id !== 'string' || !result.msg_id)
      throw new Error('JPush did not acknowledge delivery');
    return 'sent';
  }

  private async call(path: string, body?: object) {
    const suffix = path ? `/${path}` : '';
    const authorization = Buffer.from(`${this.config.appKey}:${this.config.masterSecret}`).toString(
      'base64',
    );
    const result = await this.transport(`https://api.jpush.cn/v3/push${suffix}`, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: { Authorization: `Basic ${authorization}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    });
    if (!result.ok && (!body || result.status !== 400)) throw new Error('JPush request failed');
    return result;
  }
}

@Injectable()
export class PushNotifications {
  readonly provider =
    providerMode('PUSH_PROVIDER', 'real') === 'mock' ? undefined : new JPushProvider();
}
