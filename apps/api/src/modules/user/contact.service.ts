import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type Transaction } from 'kysely';
import { Database } from '../../common/database';
import type { DB } from '../../common/database.generated';
import { decryptField, encryptField } from '../../common/field-crypto';
import { ApiError } from '../../common/http';
import { IdempotencyService } from '../../common/idempotency';
import { LedgerService } from '../../common/ledger';
import { centsForResponse } from '../../common/money';
import { allowInteraction } from '../../common/relationships';
import { integerSetting, setting } from '../home/orders/checkout.service';
import { ensureIdentities, lockActivePeople, otherPerson } from './user-access';
import type { ContactPatchDto } from './user.dto';

@Injectable()
export class ContactService {
  constructor(
    private readonly db: Database,
    private readonly idem: IdempotencyService,
    private readonly ledger: LedgerService,
  ) {}

  async configure(user: string, dto: ContactPatchDto) {
    return this.db.transaction().execute(async (tx) => {
      const [owner] = await lockActivePeople(tx, user);
      if (!owner.is_expert) throw new ApiError(40302, '只有达人可设置联系方式');
      if (dto.is_open) await ensureIdentities(tx, user);
      const previous = await tx
        .selectFrom('user_contacts')
        .select('wechat_enc')
        .where('user_id', '=', user)
        .executeTakeFirst();
      const wechat = dto.wechat ? encryptField(dto.wechat) : previous?.wechat_enc;
      if (dto.is_open && !wechat) throw new ApiError(40001, '请填写微信号');
      const values = {
        is_open: dto.is_open,
        updated_at: new Date(),
        ...(dto.wechat ? { wechat_enc: wechat } : {}),
        ...(dto.unlock_price != null ? { unlock_price: String(dto.unlock_price) } : {}),
      };
      const saved = await tx
        .insertInto('user_contacts')
        .values({ user_id: user, ...values })
        .onConflict((c) => c.column('user_id').doUpdateSet(values))
        .returning(['is_open', 'unlock_price'])
        .executeTakeFirstOrThrow();
      return { is_open: saved.is_open, unlock_price: centsForResponse(saved.unlock_price) };
    });
  }

  async status(viewer: string, target: string) {
    const selected = await this.contact(this.db, viewer, target);
    const [unlock, balance] = await Promise.all([
      this.unlockRow(this.db, viewer, target),
      this.balance(this.db, viewer),
    ]);
    const isOpen = Boolean(
      selected?.is_open && selected?.wechat_enc && (await this.enabled(this.db)),
    );
    const entitled = isOpen && Boolean(unlock);
    if (entitled) await ensureIdentities(this.db, viewer, target);
    return {
      is_open: isOpen,
      unlocked: entitled,
      unlock_price: isOpen ? centsForResponse(selected!.unlock_price) : null,
      my_coin_balance: centsForResponse(balance.toString()),
      ...(entitled ? { wechat: decryptField(selected!.wechat_enc!) } : {}),
    };
  }

  async unlock(viewer: string, target: string, key?: string) {
    otherPerson(viewer, target);
    // Keep the durable idempotency response free of the decrypted contact.
    await this.idem.run(viewer, `contact:unlock:${target}`, key, {}, async (tx) => {
      const people = await lockActivePeople(tx, viewer, target);
      const contact = await this.contact(tx, viewer, target);
      if (!(contact?.is_open && contact.wechat_enc && (await this.enabled(tx))))
        throw new ApiError(40302, '对方未开放联系方式');
      await ensureIdentities(tx, viewer, target);
      const existing = await this.unlockRow(tx, viewer, target);
      if (existing) return { id: existing.id };
      if ((await this.balance(tx, viewer)) < 0n) throw new ApiError(46001, '虚拟币余额不足');

      const account = people.find((row) => row.id === viewer)!;
      const price = BigInt(contact.unlock_price);
      if (price < 0n) throw new Error('Invalid contact price');
      const useVip =
        price > 0n &&
        account.vip_level > 0 &&
        account.vip_expires_at !== null &&
        account.vip_expires_at > new Date() &&
        (await this.hasFreeUnlock(tx, viewer, account.vip_level));
      const cost = useVip ? 0n : price;
      const purchase = await tx
        .insertInto('contact_unlocks')
        .values({
          viewer_id: viewer,
          target_id: target,
          coin_cost: cost.toString(),
          used_vip: useVip,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (cost > 0n) {
        await this.ledger.post(tx, {
          userId: viewer,
          account: 'coin',
          change: -cost,
          purpose: 'coin_spend_contact',
          bizType: 'contact',
          bizId: purchase.id,
        });
      }
      return { id: purchase.id };
    });
    const result = await this.status(viewer, target);
    if (!result.unlocked) throw new ApiError(40302, '对方未开放联系方式');
    return result;
  }

  private async contact(db: Kysely<DB>, viewer: string, target: string) {
    if (viewer !== target) await allowInteraction(db, viewer, target);
    return db
      .selectFrom('user_contacts as c')
      .innerJoin('users as u', 'u.id', 'c.user_id')
      .select(['c.is_open', 'c.wechat_enc', 'c.unlock_price'])
      .where('c.user_id', '=', target)
      .where('u.status', '=', 'active')
      .where('u.is_expert', '=', true)
      .executeTakeFirst();
  }

  private async enabled(db: Kysely<DB>) {
    const flags = await setting(db, 'feature_flags');
    return (
      flags !== null &&
      typeof flags === 'object' &&
      !Array.isArray(flags) &&
      flags.contact_unlock === true
    );
  }

  private unlockRow(db: Kysely<DB>, viewer: string, target: string) {
    return db
      .selectFrom('contact_unlocks')
      .select('id')
      .where('viewer_id', '=', viewer)
      .where('target_id', '=', target)
      .executeTakeFirst();
  }

  private async balance(db: Kysely<DB>, user: string) {
    const row = await db
      .selectFrom('wallets')
      .select('coin_balance')
      .where('user_id', '=', user)
      .executeTakeFirst();
    return BigInt(row?.coin_balance ?? '0');
  }

  private async hasFreeUnlock(tx: Transaction<DB>, user: string, level: number) {
    const plan = await tx
      .selectFrom('iap_transactions as i')
      .innerJoin('vip_plans as v', 'v.product_id', 'i.product_id')
      .select('v.daily_contact_unlocks')
      .where('i.user_id', '=', user)
      .where('i.status', '=', 'verified')
      .where('i.product_type', '=', 'vip_subscription')
      .where('i.expires_at', '>', new Date())
      .where('i.granted_vip_level', '=', level)
      .orderBy('i.expires_at', 'desc')
      .executeTakeFirst();
    const allowance =
      plan?.daily_contact_unlocks ?? (await integerSetting(tx, 'vip_default_contact_unlocks', 1));
    const {
      rows: [usage],
    } = await sql<{ count: number }>`
      select count(*)::int as count from contact_unlocks where viewer_id = ${user} and used_vip
      and created_at >= date_trunc('day', now(), 'Asia/Shanghai')
    `.execute(tx);
    return usage.count < allowance;
  }
}
