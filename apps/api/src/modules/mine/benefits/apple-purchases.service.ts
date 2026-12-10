import { Injectable } from '@nestjs/common';
import { sql, type Selectable, type Transaction } from 'kysely';
import { Database } from '../../../common/database';
import type { DB, IapTransactions } from '../../../common/database.generated';
import { ApiError } from '../../../common/http';
import { LedgerService } from '../../../common/ledger';
import { centsForResponse } from '../../../common/money';
import { SocialProviders, type ApplePurchase } from '../../../providers/social.providers';

type TransactionRow = Selectable<IapTransactions>;

@Injectable()
export class ApplePurchases {
  constructor(
    private readonly db: Database,
    private readonly ledger: LedgerService,
    private readonly providers: SocialProviders,
  ) {}

  async verify(user: string, signed: string) {
    return this.record(user, await this.providers.apple.verify(signed, user));
  }

  private record(user: string, purchase: ApplePurchase) {
    return this.db.transaction().execute(async (tx) => {
      await this.lock(tx, purchase.transactionId);
      await this.lockUser(tx, user);
      const found = await this.find(tx, purchase.transactionId);
      if (found) {
        if (found.user_id !== user || found.product_id !== purchase.productId)
          throw new ApiError(40901, '交易已被使用');
        return this.present(found);
      }
      const [coin, vip] = await Promise.all([
        tx
          .selectFrom('coin_products')
          .select(['coin_amount', 'bonus_coin'])
          .where('iap_product_id', '=', purchase.productId)
          .where('platform', '=', 'ios')
          .where('is_enabled', '=', true)
          .executeTakeFirst(),
        tx
          .selectFrom('vip_plans')
          .select(['vip_level', 'duration_days'])
          .where('product_id', '=', purchase.productId)
          .where('is_enabled', '=', true)
          .executeTakeFirst(),
      ]);
      if (!coin && !vip) throw new ApiError(40001, '内购商品不存在');
      const notice = await tx
        .selectFrom('iap_refund_notices')
        .select('transaction_id')
        .where('transaction_id', '=', purchase.transactionId)
        .executeTakeFirst();
      const amount = coin ? BigInt(coin.coin_amount) + BigInt(coin.bonus_coin) : 0n;
      if (coin && amount <= 0n) throw new ApiError(40901, '商品虚拟币数无效');
      const when = purchase.purchasedAt ?? new Date();
      const refunded = Boolean(notice || purchase.refunded);
      const expires =
        coin || !vip
          ? null
          : (purchase.expiresAt ?? new Date(+when + vip.duration_days * 86400000));
      const saved = await tx
        .insertInto('iap_transactions')
        .values({
          user_id: user,
          platform: 'ios',
          transaction_id: purchase.transactionId,
          original_transaction_id: purchase.originalId,
          product_id: purchase.productId,
          product_type: coin ? 'coin' : 'vip_subscription',
          status: refunded ? 'refunded' : 'verified',
          purchased_at: when,
          expires_at: expires,
          credited_coins: amount.toString(),
          granted_vip_level: coin ? null : vip?.vip_level,
        })
        .returningAll()
        .executeTakeFirstOrThrow();

      if (!refunded && coin) {
        await this.ledger.post(tx, {
          userId: user,
          account: 'coin',
          change: amount,
          purpose: 'coin_recharge',
          bizType: 'iap',
          bizId: saved.id,
        });
      } else if (!refunded && vip) {
        await this.updateMembership(tx, user);
      }
      return this.present(saved);
    });
  }

  async notify(signed: string, raw: Buffer, signature: string) {
    const notice = await this.providers.apple.notice(signed, raw, signature);
    if (
      notice.renewal &&
      notice.renewal.originalTransactionId &&
      this.providers.apple.boundPurchase
    ) {
      const previous = await this.db
        .selectFrom('iap_transactions')
        .select('user_id')
        .where('original_transaction_id', '=', notice.renewal.originalTransactionId)
        .where('platform', '=', 'ios')
        .where('product_type', '=', 'vip_subscription')
        .orderBy('id')
        .executeTakeFirst();
      if (previous)
        await this.record(
          previous.user_id,
          this.providers.apple.boundPurchase(notice.renewal, previous.user_id),
        );
    }
    if (!notice.refund) return { received: true };
    await this.db.transaction().execute(async (tx) => {
      await this.lock(tx, notice.transactionId);
      await tx
        .insertInto('iap_refund_notices')
        .values({ transaction_id: notice.transactionId })
        .onConflict((c) => c.column('transaction_id').doNothing())
        .execute();
      const row = await this.find(tx, notice.transactionId);
      if (!row || row.status !== 'verified') return;
      await this.lockUser(tx, row.user_id, false);
      await tx
        .updateTable('iap_transactions')
        .set({ status: 'refunded' })
        .where('id', '=', row.id)
        .where('status', '=', 'verified')
        .execute();
      if (row.product_type === 'coin' && BigInt(row.credited_coins) > 0n) {
        await this.ledger.post(tx, {
          userId: row.user_id,
          account: 'coin',
          change: -BigInt(row.credited_coins),
          purpose: 'coin_refund',
          bizType: 'iap',
          bizId: row.id,
        });
      } else if (row.product_type === 'vip_subscription') {
        await this.updateMembership(tx, row.user_id);
      }
    });
    return { received: true };
  }

  private async updateMembership(tx: Transaction<DB>, user: string) {
    const best = await tx
      .selectFrom('iap_transactions')
      .select(['granted_vip_level', 'expires_at'])
      .where('user_id', '=', user)
      .where('product_type', '=', 'vip_subscription')
      .where('status', '=', 'verified')
      .where('expires_at', '>', new Date())
      .where('granted_vip_level', 'is not', null)
      .orderBy('granted_vip_level', 'desc')
      .orderBy('expires_at', 'desc')
      .executeTakeFirst();
    await tx
      .updateTable('users')
      .set({ vip_level: best?.granted_vip_level ?? 0, vip_expires_at: best?.expires_at ?? null })
      .where('id', '=', user)
      .where('status', '=', 'active')
      .execute();
  }

  private async lockUser(tx: Transaction<DB>, id: string, needActive = true) {
    const row = await tx
      .selectFrom('users')
      .select('status')
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!row || (needActive && row.status !== 'active'))
      throw new ApiError(40302, '当前账号无法购买');
  }

  private async lock(tx: Transaction<DB>, id: string) {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`iap:${id}`}, 0))`.execute(tx);
  }

  private find(tx: Transaction<DB>, id: string) {
    return tx
      .selectFrom('iap_transactions')
      .selectAll()
      .where('transaction_id', '=', id)
      .where('platform', '=', 'ios')
      .executeTakeFirst();
  }

  private present(row: TransactionRow) {
    return {
      transaction_id: row.transaction_id,
      product_id: row.product_id,
      status: row.status,
      coins: row.status === 'verified' ? centsForResponse(row.credited_coins) : 0,
      expires_at: row.expires_at,
    };
  }
}
