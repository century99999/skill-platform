import { Injectable, Module } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { Database } from './database';
import type { DB } from './database.generated';
import { ApiError } from './http';
import { IdempotencyService } from './idempotency';

const walletColumn = { balance: 'balance', frozen: 'frozen', coin: 'coin_balance' } as const;
type Account = keyof typeof walletColumn;
type Purpose =
  | 'order_income'
  | 'order_refund'
  | 'withdraw_freeze'
  | 'withdraw_success'
  | 'withdraw_fail_unfreeze'
  | 'coin_recharge'
  | 'coin_refund'
  | 'coin_spend_contact'
  | 'coin_spend_props'
  | 'pay_with_balance'
  | 'admin_adjust';
type Posting = {
  userId: string;
  account: Account;
  change: bigint;
  purpose: Purpose;
  bizType: string;
  bizId: string;
};

@Injectable()
export class LedgerService {
  constructor(private readonly database: Database) {}

  async post(tx: Transaction<DB>, row: Posting) {
    const account = walletColumn[row.account];
    await tx
      .insertInto('wallets')
      .values({ user_id: row.userId })
      .onConflict((conflict) => conflict.column('user_id').doNothing())
      .execute();
    const wallet = await tx
      .selectFrom('wallets')
      .select(account)
      .where('user_id', '=', row.userId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const prior = await tx
      .selectFrom('wallet_ledger')
      .select(['user_id', 'change', 'balance_after'])
      .where('purpose', '=', row.purpose)
      .where('biz_type', '=', row.bizType)
      .where('biz_id', '=', row.bizId)
      .where('account', '=', row.account)
      .executeTakeFirst();

    if (prior) {
      if (prior.user_id !== row.userId || BigInt(prior.change) !== row.change) {
        throw new ApiError(40901, '资金流水业务键已使用');
      }
      return prior.balance_after;
    }
    const balance = BigInt(wallet[account]) + row.change;
    const coinRecovery =
      row.account === 'coin' && (row.change > 0n || row.purpose === 'coin_refund');
    if (balance < 0n && !coinRecovery) throw new ApiError(46001, '余额不足');
    if (balance < -9223372036854775808n) throw new ApiError(40901, '账户金额超过范围');
    if (balance > 9223372036854775807n) throw new ApiError(40901, '账户金额超过范围');

    await tx
      .updateTable('wallets')
      .set({
        [account]: balance.toString(),
        version: sql<number>`version + 1`,
        updated_at: new Date(),
      })
      .where('user_id', '=', row.userId)
      .execute();
    await tx
      .insertInto('wallet_ledger')
      .values({
        user_id: row.userId,
        account: row.account,
        purpose: row.purpose,
        biz_type: row.bizType,
        biz_id: row.bizId,
        change: row.change.toString(),
        balance_after: balance.toString(),
      })
      .execute();
    return balance.toString();
  }

  async postPlatformIncome(tx: Transaction<DB>, orderId: string, amount: bigint) {
    if (amount < 0n || amount > 9223372036854775807n) throw new ApiError(40901, '平台收入金额无效');
    if (amount === 0n) return;
    const inserted = await tx
      .insertInto('platform_income_ledger')
      .values({ order_id: orderId, amount: amount.toString() })
      .onConflict((c) => c.column('order_id').doNothing())
      .returning('order_id')
      .executeTakeFirst();
    if (inserted) return;
    const prior = await tx
      .selectFrom('platform_income_ledger')
      .select('amount')
      .where('order_id', '=', orderId)
      .executeTakeFirstOrThrow();
    if (BigInt(prior.amount) !== amount) throw new ApiError(40901, '该订单平台收入已入账');
  }

  async reconcileOrders(orderId?: string, limit?: number, issuesOnly = false) {
    const filter = orderId ? sql`where o.id = ${orderId}` : sql``;
    const result = await sql<{
      order_id: string;
      order_no: string;
      status: string;
      paid: string;
      expert: string;
      platform: string;
      refunded: string;
      held: string;
      consistent: boolean;
    }>`
      with actuals as (
        select o.id as order_id, o.order_no, o.status, o.total_amount, o.platform_fee,
               coalesce(p.amount, 0) as paid,
               case when p.channel_mode = 'live' then coalesce(s.expert_amount, 0) else o.expert_income end as expert,
               o.expert_income as expected_expert,
               coalesce(e.amount, 0) as platform, coalesce(r.amount, 0) as refunded,
               exists(select 1 from external_payment_operations x where x.payment_id = p.id and x.status = 'pending') as processing,
               exists(select 1 from external_payment_operations x where x.payment_id = p.id and x.status = 'manual') as manual,
               p.id is not null as captured, p.channel, p.channel_mode, earnings.change as expert_credit,
               earnings.user_id as credit_user, o.expert_id
        from orders o
        left join payments p on p.biz_type = case when o.source = 'demand' then 'demand' else 'order' end
          and p.biz_id = case when o.source = 'demand' then o.demand_id else o.id end and p.status = 'succeeded'
        left join platform_income_ledger e on e.order_id = o.id
        left join external_payment_operations s on s.order_id = o.id and s.kind = 'split' and s.status = 'succeeded'
        left join wallet_ledger earnings on earnings.biz_id = o.id and earnings.biz_type = 'order'
          and earnings.purpose = 'order_income' and earnings.account = 'balance'
        left join lateral (
          select sum(amount) as amount from refunds where payment_id = p.id and status = 'succeeded'
        ) r on true
        ${filter}
      ), balances as (
        select *,
          case
            when channel_mode = 'live' and (processing or status not in ('completed','refunded','cancelled'))
              then greatest(paid - expert - platform - refunded, 0)
            when status not in ('completed','refunded','cancelled') then paid
            else 0
          end as held from actuals
      ), checked as (
        select *, (
          paid = expert + platform + refunded + held
          and not manual
          and (processing or (platform = platform_fee and expert = expected_expert))
          and (expert_credit is null or credit_user = expert_id)
          and (channel is distinct from 'balance' and expert_credit is null or coalesce(expert_credit, 0) = expert)
          and case
            when status in ('pending_payment','cancelled') then
              not captured or (channel_mode = 'live' and (processing or refunded = paid))
            else captured and paid = total_amount end
        ) as consistent from balances
      )
      select order_id::text, order_no, status, paid::text, expert::text, platform::text, refunded::text, held::text, consistent
      from checked ${issuesOnly ? sql`where not consistent` : sql``}
      order by checked.order_id desc ${limit === undefined ? sql`` : sql`limit ${limit}`}
    `.execute(this.database);
    return result.rows;
  }

  async reconcile() {
    const discrepancy = await sql<{ user_id: string }>`
      select w.user_id from wallets w
      left join (
        select user_id, sum(change) filter (where account = 'balance') as balance,
               sum(change) filter (where account = 'frozen') as frozen,
               sum(change) filter (where account = 'coin') as coin
        from wallet_ledger group by user_id
      ) l on l.user_id = w.user_id
      where w.balance != coalesce(l.balance, 0) or w.frozen != coalesce(l.frozen, 0)
         or w.coin_balance != coalesce(l.coin, 0)
    `.execute(this.database);
    const orders = await this.reconcileOrders(undefined, undefined, true);
    return [...discrepancy.rows, ...orders];
  }
}

@Module({
  providers: [LedgerService, IdempotencyService],
  exports: [LedgerService, IdempotencyService],
})
export class LedgerModule {}
