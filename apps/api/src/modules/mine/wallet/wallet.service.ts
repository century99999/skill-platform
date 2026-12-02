import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Selectable, type Transaction } from 'kysely';
import { Database } from '../../../common/database';
import type { DB, Withdrawals } from '../../../common/database.generated';
import { encryptField, hashField } from '../../../common/field-crypto';
import { ApiError } from '../../../common/http';
import { IdempotencyService } from '../../../common/idempotency';
import { LedgerService } from '../../../common/ledger';
import { basisPoints, centsForResponse } from '../../../common/money';
import { makePage, readCursor } from '../../../common/pagination';
import type { PageDto } from '../../home/home.dto';
import { integerSetting, setting } from '../../home/orders/checkout.service';
import type { LedgerPageDto, WithdrawDto } from './wallet.dto';

const allowedWithdrawalTransitions: Readonly<Record<string, readonly string[]>> = {
  reviewing: ['approved', 'rejected'],
  approved: ['paying'],
  paying: ['succeeded', 'failed'],
};
type Destination = 'approved' | 'rejected' | 'paying' | 'succeeded' | 'failed';

@Injectable()
export class WalletService {
  constructor(
    private readonly db: Database,
    private readonly ledger: LedgerService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async wallet(userId: string) {
    const [row, rate, fee, min] = await Promise.all([
      this.db
        .selectFrom('wallets')
        .select(['balance', 'frozen', 'coin_balance'])
        .where('user_id', '=', userId)
        .executeTakeFirst(),
      setting(this.db, 'platform_fee_rate'),
      setting(this.db, 'withdraw_fee_rate'),
      integerSetting(this.db, 'min_withdraw'),
    ]);
    return {
      balance: centsForResponse(row?.balance ?? '0'),
      frozen: centsForResponse(row?.frozen ?? '0'),
      coin_balance: centsForResponse(row?.coin_balance ?? '0'),
      platform_fee_rate: rate,
      withdraw_fee_rate: fee,
      min_withdraw: min,
    };
  }

  async history(userId: string, page: LedgerPageDto) {
    const scope = `wallet:ledger:${userId}:${page.account ?? ''}`;
    const cursor = readCursor(page.cursor, scope);
    const limit = page.limit ?? 20;
    let query = this.db
      .selectFrom('wallet_ledger')
      .select([
        'id',
        'account',
        'purpose',
        'change',
        'balance_after',
        'biz_type',
        'biz_id',
        'created_at',
      ])
      .where('user_id', '=', userId);
    if (page.account) query = query.where('account', '=', page.account);
    if (cursor) query = query.where('id', '<', cursor.id);
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({
        ...row,
        change: centsForResponse(row.change),
        balance_after: centsForResponse(row.balance_after),
        sort_key: row.id,
      })),
      limit,
      scope,
    );
  }

  async request(userId: string, body: WithdrawDto, key: string | undefined) {
    const sensitive = JSON.stringify(body.account_info);
    if (Object.keys(body.account_info).length === 0 || Buffer.byteLength(sensitive) > 3000) {
      throw new ApiError(40001, '提现账户资料无效');
    }
    return this.idempotency.run(userId, 'create:withdrawal', key, body, async (tx) => {
      const user = await tx
        .selectFrom('users')
        .select('status')
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (user?.status !== 'active') throw new ApiError(40901, '当前账号状态无法提现');
      const verified = await tx
        .selectFrom('identity_verifications')
        .select('id')
        .where('user_id', '=', userId)
        .where('status', '=', 'passed')
        .executeTakeFirst();
      if (!verified) throw new ApiError(40301, '提现需要实名认证');
      const [minimum, dayCount, dayMax, fee] = await Promise.all([
        integerSetting(tx, 'min_withdraw'),
        integerSetting(tx, 'withdraw_daily_count', 3),
        integerSetting(tx, 'withdraw_daily_max', 1000000),
        setting(tx, 'withdraw_fee_rate'),
      ]);
      const amount = BigInt(body.amount);
      if (amount < BigInt(minimum)) throw new ApiError(40001, '低于最低提现金额');
      const usage = await sql<{ count: number; total: string }>`
        select count(*)::int as count, coalesce(sum(amount), 0)::text as total
        from withdrawals where user_id = ${userId} and created_at >= date_trunc('day', now(), 'Asia/Shanghai')
      `.execute(tx);
      if (
        usage.rows[0].count >= dayCount ||
        BigInt(usage.rows[0].total) + amount > BigInt(dayMax)
      ) {
        throw new ApiError(42901, '已达到每日提现限额');
      }
      const charge = (amount * basisPoints(fee)) / 10000n;
      if (charge >= amount) throw new ApiError(40001, '提现金额不足以支付手续费');

      const row = await tx
        .insertInto('withdrawals')
        .values({
          withdraw_no: `w_${randomUUID().replaceAll('-', '')}`,
          user_id: userId,
          amount: amount.toString(),
          service_charge: charge.toString(),
          actual_amount: (amount - charge).toString(),
          channel: body.channel,
          account_info_enc: encryptField(sensitive),
          account_info_hash: hashField('withdrawal-account', sensitive),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const base = {
        userId,
        purpose: 'withdraw_freeze' as const,
        bizType: 'withdrawal',
        bizId: row.id,
      };
      await this.ledger.post(tx, { ...base, account: 'balance', change: -amount });
      await this.ledger.post(tx, { ...base, account: 'frozen', change: amount });
      return this.present(row);
    });
  }

  async withdrawals(userId: string, page: PageDto) {
    const scope = `withdrawals:${userId}`;
    const cursor = readCursor(page.cursor, scope);
    const limit = page.limit ?? 20;
    let query = this.db.selectFrom('withdrawals').selectAll().where('user_id', '=', userId);
    if (cursor) query = query.where('id', '<', cursor.id);
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({ ...this.present(row), sort_key: row.id })),
      limit,
      scope,
    );
  }

  async changeStatus(id: string, next: Destination, reviewer?: string, reason?: string) {
    return this.db
      .transaction()
      .execute((tx) => this.changeStatusIn(tx, id, next, reviewer, reason));
  }

  async changeStatusIn(
    tx: Transaction<DB>,
    id: string,
    next: Destination,
    reviewer?: string,
    reason?: string,
  ) {
    const row = await tx
      .selectFrom('withdrawals')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new ApiError(40001, '提现记录不存在');
    if (row.status === next) return this.present(row);
    if (!allowedWithdrawalTransitions[row.status]?.includes(next)) {
      throw new ApiError(40901, '提现状态不支持此操作');
    }
    const amount = BigInt(row.amount);
    const final = ['succeeded', 'failed', 'rejected'].includes(next);
    const base = { userId: row.user_id, bizType: 'withdrawal', bizId: id };

    if (next === 'succeeded') {
      await this.ledger.post(tx, {
        ...base,
        account: 'frozen',
        purpose: 'withdraw_success',
        change: -amount,
      });
    } else if (next === 'failed' || next === 'rejected') {
      await this.ledger.post(tx, {
        ...base,
        account: 'frozen',
        purpose: 'withdraw_fail_unfreeze',
        change: -amount,
      });
      await this.ledger.post(tx, {
        ...base,
        account: 'balance',
        purpose: 'withdraw_fail_unfreeze',
        change: amount,
      });
    }
    const updated = await tx
      .updateTable('withdrawals')
      .set({
        status: next,
        reviewed_by: reviewer ?? row.reviewed_by,
        reject_reason:
          next === 'rejected' || next === 'failed'
            ? reason?.trim() || '提现未完成'
            : row.reject_reason,
        finished_at: final ? new Date() : null,
      })
      .where('id', '=', id)
      .where('status', '=', row.status)
      .returningAll()
      .executeTakeFirstOrThrow();
    return this.present(updated);
  }

  private present(row: Selectable<Withdrawals>) {
    return {
      id: row.id,
      withdraw_no: row.withdraw_no,
      channel: row.channel,
      status: row.status,
      amount: centsForResponse(row.amount),
      service_charge: centsForResponse(row.service_charge),
      actual_amount: centsForResponse(row.actual_amount),
      reject_reason: row.reject_reason,
      created_at: row.created_at,
      finished_at: row.finished_at,
    };
  }
}
