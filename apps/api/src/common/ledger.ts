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
    return discrepancy.rows;
  }
}

@Module({
  providers: [LedgerService, IdempotencyService],
  exports: [LedgerService, IdempotencyService],
})
export class LedgerModule {}
