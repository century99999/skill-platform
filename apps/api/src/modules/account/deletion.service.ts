import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type Transaction } from 'kysely';
import { Database } from '../../common/database';
import type { DB } from '../../common/database.generated';
import { encryptField, hashField } from '../../common/field-crypto';
import { ApiError, type Actor } from '../../common/http';
import { SmsService } from './sms.service';

const coolingPeriodMs = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class DeletionService {
  constructor(
    private readonly db: Database,
    private readonly sms: SmsService,
  ) {}

  async request(actor: Actor, code: string, reason?: string) {
    return this.db.transaction().execute(async (tx) => {
      const user = await tx
        .selectFrom('users')
        .select(['status', 'phone_hash'])
        .where('id', '=', actor.sub)
        .forUpdate()
        .executeTakeFirst();
      if (user?.status !== 'active') throw new ApiError(40901, '当前账号无法申请注销');
      await this.sms.verifyDigest(user.phone_hash, 'delete', code);
      const conflict = await this.blockingReason(tx, actor.sub);
      if (conflict) throw new ApiError(40901, conflict);

      const executeAt = new Date(Date.now() + coolingPeriodMs);
      await tx
        .insertInto('account_deletions')
        .values({
          user_id: actor.sub,
          reason: reason?.trim() || null,
          execute_at: executeAt,
        })
        .execute();
      await tx
        .updateTable('users')
        .set({ status: 'deleting', updated_at: new Date() })
        .where('id', '=', actor.sub)
        .where('status', '=', 'active')
        .execute();
      return { status: 'pending', execute_at: executeAt };
    });
  }

  async cancel(actor: Actor) {
    return this.db.transaction().execute(async (tx) => {
      const user = await tx
        .selectFrom('users')
        .select('status')
        .where('id', '=', actor.sub)
        .forUpdate()
        .executeTakeFirst();
      if (user?.status !== 'deleting') throw new ApiError(40901, '当前没有待撤销的注销申请');
      const pending = await tx
        .updateTable('account_deletions')
        .set({ status: 'cancelled' })
        .where('user_id', '=', actor.sub)
        .where('status', '=', 'pending')
        .where('execute_at', '>', new Date())
        .returning('id')
        .executeTakeFirst();
      if (!pending) throw new ApiError(40901, '注销冷静期已经结束');
      await tx
        .updateTable('users')
        .set({ status: 'active', updated_at: new Date() })
        .where('id', '=', actor.sub)
        .where('status', '=', 'deleting')
        .execute();
      return { status: 'cancelled' };
    });
  }

  async executeDue(now = new Date()) {
    let processed = 0;
    for (;;) {
      const due = await this.db
        .selectFrom('account_deletions')
        .select(['id', 'user_id'])
        .where('status', '=', 'pending')
        .where('execute_at', '<=', now)
        .orderBy('execute_at')
        .orderBy('id')
        .limit(100)
        .execute();
      if (due.length === 0) return processed;
      for (const entry of due) {
        await this.db.transaction().execute(async (tx) => {
          const user = await tx
            .selectFrom('users')
            .select('status')
            .where('id', '=', entry.user_id)
            .forUpdate()
            .executeTakeFirstOrThrow();
          const pending = await tx
            .selectFrom('account_deletions')
            .select('id')
            .where('id', '=', entry.id)
            .where('status', '=', 'pending')
            .where('execute_at', '<=', now)
            .executeTakeFirst();
          if (!pending) return;

          const conflict =
            user.status === 'deleting'
              ? await this.blockingReason(tx, entry.user_id)
              : '当前账号状态不允许注销';
          if (conflict) {
            await tx
              .updateTable('account_deletions')
              .set({ status: 'rejected', reject_reason: conflict })
              .where('id', '=', entry.id)
              .execute();
            await tx
              .updateTable('users')
              .set({ status: 'active', updated_at: now })
              .where('id', '=', entry.user_id)
              .where('status', '=', 'deleting')
              .execute();
          } else {
            await this.anonymize(tx, entry.user_id, now);
            await tx
              .updateTable('account_deletions')
              .set({ status: 'done', reason: null })
              .where('id', '=', entry.id)
              .execute();
          }
          processed++;
        });
      }
    }
  }

  private async blockingReason(tx: Transaction<DB>, userId: string) {
    const dispute = await tx
      .selectFrom('disputes')
      .innerJoin('orders', 'orders.id', 'disputes.order_id')
      .select('disputes.id')
      .where('disputes.status', '=', 'open')
      .where((eb) =>
        eb.or([eb('orders.buyer_id', '=', userId), eb('orders.expert_id', '=', userId)]),
      )
      .executeTakeFirst();
    if (dispute) return '有待处理的订单纠纷，暂不能注销';

    const order = await tx
      .selectFrom('orders')
      .select('id')
      .where((eb) => eb.or([eb('buyer_id', '=', userId), eb('expert_id', '=', userId)]))
      .where('status', 'not in', ['completed', 'cancelled', 'refunded'])
      .executeTakeFirst();
    if (order) return '有进行中的订单，暂不能注销';
    const demand = await tx
      .selectFrom('demands')
      .select('id')
      .where('publisher_id', '=', userId)
      .where('status', 'in', ['pending_payment', 'open'])
      .executeTakeFirst();
    if (demand) return '有进行中的需求，暂不能注销';

    const wallet = await tx
      .selectFrom('wallets')
      .select('user_id')
      .where('user_id', '=', userId)
      .where((eb) => eb.or([eb('balance', '>', '0'), eb('frozen', '>', '0')]))
      .executeTakeFirst();
    if (wallet) return '请处理钱包余额或待完成的提现后再注销';
    return null;
  }

  private async anonymize(tx: Transaction<DB>, userId: string, now: Date) {
    const replacement = `deleted:${randomUUID()}`;
    await tx
      .updateTable('users')
      .set({
        phone_enc: encryptField(replacement),
        phone_hash: hashField('phone', replacement),
        password_hash: null,
        nickname: '已注销用户',
        avatar_url: null,
        gender: 0,
        birthday: null,
        bio: null,
        city_code: null,
        is_expert: false,
        vip_level: 0,
        vip_expires_at: null,
        profile_initialized_at: null,
        status: 'deleted',
        updated_at: now,
      })
      .where('id', '=', userId)
      .execute();

    await tx
      .updateTable('refresh_tokens')
      .set({ revoked_at: now, device_id: null })
      .where('user_id', '=', userId)
      .execute();
    await tx.deleteFrom('user_oauth').where('user_id', '=', userId).execute();
    await tx.deleteFrom('identity_verifications').where('user_id', '=', userId).execute();
    await tx.deleteFrom('user_certifications').where('user_id', '=', userId).execute();
    await tx.deleteFrom('user_settings').where('user_id', '=', userId).execute();
    await tx.deleteFrom('user_contacts').where('user_id', '=', userId).execute();
    await tx.deleteFrom('user_locations').where('user_id', '=', userId).execute();
  }
}
