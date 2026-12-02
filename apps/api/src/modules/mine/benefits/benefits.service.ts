import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { couponDiscount } from '../../../common/coupons';
import { Database } from '../../../common/database';
import { ApiError } from '../../../common/http';
import { centsForResponse } from '../../../common/money';
import { makePage, readCursor } from '../../../common/pagination';
import type { AvailableCouponsDto, CouponPageDto } from './benefits.dto';

@Injectable()
export class BenefitsService {
  constructor(private readonly db: Database) {}

  async coinProducts(platform: 'ios' | 'android') {
    const rows = await this.db
      .selectFrom('coin_products')
      .select([
        'id',
        'iap_product_id',
        'name',
        'coin_amount',
        'bonus_coin',
        'price_cny',
        'platform',
      ])
      .where('platform', '=', platform)
      .where('is_enabled', '=', true)
      .orderBy('sort')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      ...row,
      coin_amount: centsForResponse(row.coin_amount),
      bonus_coin: centsForResponse(row.bonus_coin),
      price_cny: centsForResponse(row.price_cny),
    }));
  }

  async vipPlans() {
    const rows = await this.db
      .selectFrom('vip_plans')
      .select([
        'id',
        'product_id',
        'name',
        'vip_level',
        'duration_days',
        'price_cny',
        'daily_contact_unlocks',
      ])
      .where('is_enabled', '=', true)
      .orderBy('vip_level')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({ ...row, price_cny: centsForResponse(row.price_cny) }));
  }

  async coupons(user: string, page: CouponPageDto, options?: { category: number; amount: bigint }) {
    const scope = `coupons:${user}:${page.status ?? ''}:${options?.category ?? ''}:${options?.amount ?? ''}`;
    const focus = readCursor(page.cursor, scope);
    const limit = page.limit ?? 20;
    const effectiveStatus = sql<string>`case when uc.status = 'unused' and uc.expires_at <= now() then 'expired' else uc.status end`;
    let query = this.db
      .selectFrom('user_coupons as uc')
      .innerJoin('coupon_templates as t', 't.id', 'uc.template_id')
      .select([
        'uc.id',
        'uc.template_id',
        'uc.order_id',
        'uc.expires_at',
        't.name',
        't.coupon_type',
        't.value',
        't.min_amount',
        't.category_id',
      ])
      .select(effectiveStatus.as('status'))
      .where('uc.user_id', '=', user);
    if (page.status) query = query.where(effectiveStatus, '=', page.status);
    if (focus) query = query.where('uc.id', '<', focus.id);
    if (options)
      query = query
        .where('t.is_enabled', '=', true)
        .where('t.min_amount', '<=', options.amount.toString())
        .where((eb) =>
          eb.or([eb('t.category_id', 'is', null), eb('t.category_id', '=', options.category)]),
        );
    const rows = await query
      .orderBy('uc.id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({
        ...row,
        value: centsForResponse(row.value),
        min_amount: centsForResponse(row.min_amount),
        sort_key: row.id,
        ...(options
          ? {
              discount: centsForResponse(
                couponDiscount(options.amount, row.coupon_type, BigInt(row.value)).toString(),
              ),
            }
          : {}),
      })),
      limit,
      scope,
    );
  }

  async available(user: string, dto: AvailableCouponsDto) {
    const item = await this.db
      .selectFrom('skills')
      .select('category_id')
      .where('id', '=', dto.skill_id)
      .where('status', '=', 'online')
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!item) throw new ApiError(40001, '技能不可用');
    return this.coupons(
      user,
      { ...dto, status: 'unused' },
      { category: item.category_id, amount: BigInt(dto.amount) },
    );
  }

  async grade(user: string) {
    const grade = await this.db
      .selectFrom('user_grades as ug')
      .innerJoin('grade_levels as gl', 'gl.level', 'ug.level')
      .select(['ug.score', 'ug.level', 'gl.name', 'gl.recommend_weight'])
      .where('ug.user_id', '=', user)
      .executeTakeFirst();
    const current = grade ?? { score: 0, level: 0, name: '新手', recommend_weight: '1.00' };
    const next = await this.db
      .selectFrom('grade_levels')
      .select(['level', 'name', 'min_score'])
      .where('min_score', '>', current.score)
      .orderBy('min_score')
      .orderBy('level')
      .executeTakeFirst();
    return {
      ...current,
      next_level: next ? { ...next, required_score: next.min_score - current.score } : null,
    };
  }

  privileges() {
    return this.db
      .selectFrom('grade_privileges')
      .selectAll()
      .orderBy('min_level')
      .orderBy('id')
      .execute();
  }

  tasks(user: string) {
    return this.db
      .selectFrom('grade_tasks as t')
      .selectAll('t')
      .select((eb) =>
        eb
          .exists(
            eb
              .selectFrom('user_task_records as r')
              .select('r.id')
              .whereRef('r.task_id', '=', 't.id')
              .where('r.user_id', '=', user),
          )
          .as('completed'),
      )
      .orderBy('t.id')
      .execute();
  }

  async expireCoupons(now = new Date()) {
    await this.db
      .updateTable('user_coupons')
      .set({ status: 'expired' })
      .where('status', '=', 'unused')
      .where('expires_at', '<=', now)
      .execute();
  }
}
