import { Injectable, Logger, Module } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../../common/database';
import { appleSalesReport } from '../../providers/apple-sales';
import { PaymentGateway } from '../../providers/payment.provider';
import { ProvidersModule } from '../../providers/providers.module';
import { SocialProviders } from '../../providers/social.providers';
import {
  readAlipayTradeBill,
  readAppleSalesReport,
  readWechatTradeBill,
  readWechatSplitBill,
  type StatementLine,
} from './channel-statements';

type Channel = 'wechat' | 'alipay' | 'apple';
type Counterpart = {
  kind: 'payment' | 'refund' | 'split' | 'platform_fee' | 'iap' | 'report';
  reference: string;
  amount: bigint;
  providerId?: string;
  expectedOnDay?: boolean;
};
type Difference = {
  kind: Counterpart['kind'];
  reference: string;
  reason: 'missing_locally' | 'missing_on_statement' | 'mismatch' | 'statement_unavailable';
  local_value?: string;
  provider_value?: string;
};

export function compareStatement(expected: Counterpart[], actual: Counterpart[]) {
  const key = ({ kind, reference }: Counterpart) => `${kind}:${reference}`;
  const local = new Map(expected.map((line) => [key(line), line]));
  const report = new Map(actual.map((line) => [key(line), line]));
  if (report.size !== actual.length || local.size !== expected.length)
    throw new Error('Duplicate statement rows');
  const differences: Difference[] = [];
  for (const current of actual) {
    const prior = local.get(key(current));
    if (!prior) {
      differences.push({
        kind: current.kind,
        reference: current.reference,
        reason: 'missing_locally',
        provider_value: current.amount.toString(),
      });
    } else if (
      prior.amount !== current.amount ||
      (current.providerId && prior.providerId !== current.providerId)
    ) {
      differences.push({
        kind: current.kind,
        reference: current.reference,
        reason: 'mismatch',
        local_value: prior.amount.toString(),
        provider_value: current.amount.toString(),
      });
    }
  }
  for (const prior of expected) {
    if (prior.expectedOnDay !== false && !report.has(key(prior)))
      differences.push({
        kind: prior.kind,
        reference: prior.reference,
        reason: 'missing_on_statement',
        local_value: prior.amount.toString(),
      });
  }
  return differences;
}

function dayIn(zone: string, date: Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function yesterday(zone: string) {
  const today = dayIn(zone, new Date());
  return new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
}

@Injectable()
export class ChannelReconciliation {
  private readonly logger = new Logger(ChannelReconciliation.name);

  constructor(
    private readonly db: Database,
    private readonly payments: PaymentGateway,
    private readonly social: SocialProviders,
  ) {}

  active() {
    return !this.payments.provider.mock || process.env.APPLE_IAP_ENVIRONMENT === 'production';
  }

  async daily() {
    const date = yesterday('Asia/Shanghai');
    if (!this.payments.provider.mock) {
      await this.check(date, 'wechat', () => this.wechat(date));
      await this.check(date, 'alipay', () => this.alipay(date));
    }
    if (process.env.APPLE_IAP_ENVIRONMENT === 'production') {
      const appleDate = yesterday('America/Los_Angeles');
      await this.check(appleDate, 'apple', () => this.apple(appleDate));
    }
  }

  private async wechat(date: string) {
    const gateway = this.payments.provider.wechat;
    if (!gateway) throw new Error('WeChat unavailable');
    const [trade, split] = await Promise.all([gateway.tradeBill(date), gateway.splitBill(date)]);
    if (!split.length) throw new Error('Missing WeChat split statement');
    const lines = readWechatTradeBill(trade);
    const splitLines = readWechatSplitBill(split);
    const diffs = await this.money(date, 'wechat', lines);
    const first = new Date(`${date}T00:00:00+08:00`);
    const end = new Date(+first + 86400000);
    const ids = splitLines.map((line) => line.reference);
    const local = await this.db
      .selectFrom('external_payment_operations as x')
      .innerJoin('payments as p', 'p.id', 'x.payment_id')
      .select(['x.operation_no', 'x.expert_amount', 'x.provider_ref', 'x.completed_at'])
      .where('x.kind', '=', 'split')
      .where('x.status', '=', 'succeeded')
      .where('p.channel', '=', 'wechat')
      .where('x.expert_amount', '>', '0')
      .where((eb) =>
        eb.or([
          eb.and([eb('x.completed_at', '>=', first), eb('x.completed_at', '<', end)]),
          sql<boolean>`x.operation_no = any(${ids}::text[])`,
        ]),
      )
      .execute();
    diffs.push(
      ...compareStatement(
        local.map((row) => ({
          kind: 'split' as const,
          reference: row.operation_no,
          amount: BigInt(row.expert_amount ?? '0'),
          providerId: row.provider_ref ?? '',
          expectedOnDay: Boolean(
            row.completed_at && row.completed_at >= first && row.completed_at < end,
          ),
        })),
        splitLines,
      ),
    );
    return { lines: lines.length + splitLines.length, diffs };
  }

  private async alipay(date: string) {
    const gateway = this.payments.provider.alipay;
    if (!gateway) throw new Error('Alipay unavailable');
    const [trade, balance] = await Promise.all([
      gateway.bill(date, 'trade'),
      gateway.bill(date, 'signcustomer'),
    ]);
    if (!balance.length) throw new Error('Missing Alipay funds statement');
    const lines = readAlipayTradeBill(trade);
    return { lines: lines.length, diffs: await this.money(date, 'alipay', lines) };
  }

  private async money(date: string, channel: 'wechat' | 'alipay', report: StatementLine[]) {
    const first = new Date(`${date}T00:00:00+08:00`);
    const end = new Date(+first + 86400000);
    const reportedPayments = report
      .filter(({ kind }) => kind === 'payment')
      .map(({ reference }) => reference);
    const reportedRefunds = report
      .filter(({ kind }) => kind === 'refund')
      .map(({ reference }) => reference);
    const paymentRows = await this.db
      .selectFrom('payments')
      .select(['payment_no', 'channel_trade_no', 'amount', 'paid_at'])
      .where('channel', '=', channel)
      .where('channel_mode', '=', 'live')
      .where('status', '=', 'succeeded')
      .where((eb) =>
        eb.or([
          eb.and([eb('paid_at', '>=', first), eb('paid_at', '<', end)]),
          sql<boolean>`payment_no = any(${reportedPayments}::text[])`,
        ]),
      )
      .execute();
    const refunds = await this.db
      .selectFrom('refunds as r')
      .innerJoin('payments as p', 'p.id', 'r.payment_id')
      .innerJoin('external_payment_operations as x', 'x.refund_no', 'r.refund_no')
      .select(['r.refund_no', 'r.amount', 'r.channel_refund_no', 'x.completed_at'])
      .where('p.channel', '=', channel)
      .where('p.channel_mode', '=', 'live')
      .where('r.status', '=', 'succeeded')
      .where((eb) =>
        eb.or([
          eb.and([eb('x.completed_at', '>=', first), eb('x.completed_at', '<', end)]),
          sql<boolean>`r.refund_no = any(${reportedRefunds}::text[])`,
        ]),
      )
      .execute();
    const reflected = (time: Date | null) => time !== null && time >= first && time < end;
    const expected: Counterpart[] = [
      ...paymentRows.map((r) => ({
        kind: 'payment' as const,
        reference: r.payment_no,
        amount: BigInt(r.amount),
        providerId: r.channel_trade_no ?? '',
        expectedOnDay: reflected(r.paid_at),
      })),
      ...refunds.map((r) => ({
        kind: 'refund' as const,
        reference: r.refund_no,
        amount: BigInt(r.amount),
        providerId: r.channel_refund_no ?? '',
        expectedOnDay: reflected(r.completed_at),
      })),
    ];
    const diffs = compareStatement(expected, report);
    const settlements = await this.db
      .selectFrom('external_payment_operations as x')
      .innerJoin('payments as p', 'p.id', 'x.payment_id')
      .leftJoin('platform_income_ledger as e', 'e.order_id', 'x.order_id')
      .select([
        'x.operation_no',
        'x.platform_amount',
        'x.expert_amount',
        'x.status',
        'p.amount as paid',
        'e.amount as actual_fee',
        sql<string>`coalesce((select sum(r.amount) from refunds r where r.payment_id = p.id and r.status = 'succeeded'),0)::text`.as(
          'refunded',
        ),
      ])
      .where('p.channel', '=', channel)
      .where('x.kind', '=', 'split')
      .where((eb) =>
        eb.or([
          eb('x.status', '=', 'manual'),
          eb.and([eb('x.completed_at', '>=', first), eb('x.completed_at', '<', end)]),
        ]),
      )
      .execute();

    for (const item of settlements) {
      const fee = BigInt(item.platform_amount ?? '0');
      const actual = BigInt(item.actual_fee ?? '0');
      if (item.status === 'manual') {
        diffs.push({
          kind: 'split',
          reference: item.operation_no,
          reason: 'missing_on_statement',
          local_value: item.expert_amount ?? '0',
        });
      } else if (
        fee !== actual ||
        BigInt(item.paid) !== BigInt(item.expert_amount ?? '0') + BigInt(item.refunded) + actual
      ) {
        diffs.push({
          kind: 'platform_fee',
          reference: item.operation_no,
          reason: 'mismatch',
          local_value: actual.toString(),
          provider_value: fee.toString(),
        });
      }
    }
    return diffs;
  }

  private async apple(date: string) {
    const apple = this.social.apple;
    if (!apple.recentNotices) throw new Error('Apple unavailable');
    const from = this.appleMidnight(date);
    const next = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
    const to = this.appleMidnight(next);
    const [sales, notices, products, iap] = await Promise.all([
      appleSalesReport(date).then(readAppleSalesReport),
      apple.recentNotices(from, to),
      this.db
        .selectFrom('coin_products')
        .select('iap_product_id as sku')
        .where('platform', '=', 'ios')
        .union(this.db.selectFrom('vip_plans').select('product_id as sku'))
        .execute(),
      this.db
        .selectFrom('iap_transactions')
        .select('product_id')
        .where('platform', '=', 'ios')
        .where('purchased_at', '>=', from)
        .where('purchased_at', '<', to)
        .execute(),
    ]);
    const sku = new Set(products.map((product) => product.sku));
    const total = (rows: Array<{ sku: string; units: bigint }>) => {
      const values = new Map<string, bigint>();
      for (const row of rows) values.set(row.sku, (values.get(row.sku) ?? 0n) + row.units);
      return [...values].map(([reference, amount]) => ({
        kind: 'iap' as const,
        reference: `sales:${reference}`,
        amount,
      }));
    };
    const diffs = compareStatement(
      total(iap.map((row) => ({ sku: row.product_id, units: 1n }))),
      total(sales.filter((row) => sku.has(row.sku) && !row.returned)),
    );
    const ids = new Set<string>();
    for (const signed of notices) {
      const parsed = await apple.notice(signed, Buffer.alloc(0), '');
      if (parsed.refund) ids.add(parsed.transactionId);
    }
    if (ids.size) {
      const local = await this.db
        .selectFrom('iap_refund_notices')
        .select('transaction_id')
        .where(sql<boolean>`transaction_id = any(${[...ids]}::text[])`)
        .execute();
      for (const row of local) ids.delete(row.transaction_id);
      for (const reference of ids)
        diffs.push({ kind: 'iap', reference: `refund:${reference}`, reason: 'missing_locally' });
    }
    return { lines: sales.length + notices.length, diffs };
  }

  private appleMidnight(date: string) {
    const noon = new Date(`${date}T12:00:00Z`);
    const timezone = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      timeZoneName: 'longOffset',
    });
    const offset = timezone
      .formatToParts(noon)
      .find((part) => part.type === 'timeZoneName')
      ?.value.slice(3);
    if (!offset) throw new Error('App Store report time zone unavailable');
    // On a daylight-saving transition midnight uses the preceding evening's offset.
    const preceding = new Date(+noon - 8 * 3600000);
    const midnightOffset =
      timezone
        .formatToParts(preceding)
        .find((part) => part.type === 'timeZoneName')
        ?.value.slice(3) ?? offset;
    return new Date(`${date}T00:00:00${midnightOffset}`);
  }

  private async check(
    date: string,
    channel: Channel,
    action: () => Promise<{ lines: number; diffs: Difference[] }>,
  ) {
    let diffs: Difference[];
    let count = 0;
    let status: 'checked' | 'error' = 'checked';
    try {
      const result = await action();
      diffs = result.diffs;
      count = result.lines;
    } catch {
      status = 'error';
      diffs = [{ kind: 'report', reference: date, reason: 'statement_unavailable' }];
    }
    diffs = [...new Map(diffs.map((row) => [`${row.kind}:${row.reference}`, row])).values()];
    const reportDay = sql<Date>`${date}::date`;
    await this.db.transaction().execute(async (tx) => {
      const fields = {
        status,
        report_rows: count,
        differences: diffs.length,
        checked_at: new Date(),
      };
      await tx
        .insertInto('channel_reconciliation_runs')
        .values({ report_day: reportDay, channel, ...fields })
        .onConflict((conflict) => conflict.columns(['report_day', 'channel']).doUpdateSet(fields))
        .execute();
      await tx
        .deleteFrom('channel_reconciliation_differences')
        .where('report_day', '=', reportDay)
        .where('channel', '=', channel)
        .execute();
      if (diffs.length) {
        await tx
          .insertInto('channel_reconciliation_differences')
          .values(diffs.map((row) => ({ ...row, report_day: reportDay, channel })))
          .execute();
      }
    });
    if (diffs.length)
      this.logger.error(
        `Channel statement has discrepancies channel=${channel} day=${date} count=${diffs.length}`,
      );
  }
}

@Module({
  imports: [ProvidersModule],
  providers: [ChannelReconciliation],
  exports: [ChannelReconciliation],
})
export class ChannelReconciliationModule {}
