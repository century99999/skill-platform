import { Injectable } from '@nestjs/common';
import { sql, type Kysely, type Transaction } from 'kysely';
import { couponDiscount } from '../../../common/coupons';
import { Database } from '../../../common/database';
import type { DB } from '../../../common/database.generated';
import { ApiError } from '../../../common/http';
import { basisPoints, centsForResponse, configInteger } from '../../../common/money';
import { allowInteraction } from '../../../common/relationships';
import { MapDistance } from '../../../providers/map.provider';
import { readCoordinates, type Coordinates } from '../geo';
import type { OrderQuoteDto } from './order.dto';

const maxBigint = 9223372036854775807n;

export async function setting(db: Kysely<DB>, key: string) {
  const row = await db
    .selectFrom('app_configs')
    .select('value')
    .where('key', '=', key)
    .executeTakeFirst();
  return row?.value;
}

export async function integerSetting(db: Kysely<DB>, key: string, fallback?: number) {
  return configInteger(await setting(db, key), fallback);
}

export type Checkout = {
  expertId: string;
  skillId: string;
  unit: bigint;
  subtotal: bigint;
  trip: bigint;
  tripDistanceFallback: boolean;
  discount: bigint;
  total: bigint;
  rate: string;
  start: Date;
  position?: Coordinates;
  couponId?: string;
};

@Injectable()
export class CheckoutService {
  constructor(
    private readonly database: Database,
    private readonly map: MapDistance,
  ) {}

  async preview(buyerId: string, body: OrderQuoteDto) {
    const quote = await this.calculate(this.database, buyerId, body, false);
    const parts = (value: bigint) => centsForResponse(value.toString());
    return {
      unit_price: parts(quote.unit),
      quantity: body.quantity,
      subtotal: parts(quote.subtotal),
      trip_fee: parts(quote.trip),
      trip_distance_fallback: quote.tripDistanceFallback,
      coupon_discount: parts(quote.discount),
      total_amount: parts(quote.total),
      platform_fee_rate: quote.rate,
    };
  }

  async calculate(
    db: Kysely<DB>,
    buyerId: string,
    body: OrderQuoteDto,
    lock: boolean,
  ): Promise<Checkout> {
    this.validId(body.skill_id);
    if (body.coupon_id) this.validId(body.coupon_id);
    const start = new Date(body.service_start_at);
    if (start <= new Date()) throw new ApiError(40001, '服务时间必须在将来');
    const position = readCoordinates(body);
    const owner = await db
      .selectFrom('skills')
      .select('user_id')
      .where('id', '=', body.skill_id)
      .executeTakeFirst();
    if (!owner) throw new ApiError(40001, '技能不存在或不可下单');
    if (owner.user_id === buyerId) throw new ApiError(40001, '不能购买自己的技能');

    let peopleQuery = db
      .selectFrom('users')
      .select(['id', 'status', 'role'])
      .where('id', 'in', [buyerId, owner.user_id])
      .orderBy('id');
    if (lock) peopleQuery = peopleQuery.forUpdate();
    const people = await peopleQuery.execute();
    if (
      people.length !== 2 ||
      people.some((person) => person.status !== 'active' || person.role !== 'user')
    ) {
      throw new ApiError(40901, '双方账号必须处于可交易状态');
    }
    await allowInteraction(db, buyerId, owner.user_id);

    const skill = await db
      .selectFrom('skills as s')
      .innerJoin('skill_categories as c', 'c.id', 's.category_id')
      .select([
        's.id',
        's.price',
        's.service_modes',
        's.service_radius_km',
        's.category_id',
        'c.allow_onsite',
      ])
      .where('s.id', '=', body.skill_id)
      .where('s.status', '=', 'online')
      .where('s.deleted_at', 'is', null)
      .where('c.is_enabled', '=', true)
      .executeTakeFirst();
    if (!skill || !skill.service_modes.includes(body.service_mode))
      throw new ApiError(40001, '技能当前不可按该方式下单');
    if (body.service_mode === 'onsite' && !skill.allow_onsite)
      throw new ApiError(40001, '该分类不支持上门服务');

    if (body.service_mode !== 'online') {
      const verified = await db
        .selectFrom('identity_verifications')
        .select('id')
        .where('user_id', '=', buyerId)
        .where('status', '=', 'passed')
        .executeTakeFirst();
      if (!verified) throw new ApiError(40301, '线下订单需要实名认证');
    }
    if (body.service_mode === 'onsite' && !position)
      throw new ApiError(40001, '上门服务需要提供经纬度');
    const { trip, tripDistanceFallback } =
      body.service_mode === 'onsite' && position
        ? await this.fare(db, owner.user_id, position, skill.service_radius_km)
        : { trip: 0n, tripDistanceFallback: false };
    const unit = BigInt(skill.price);
    const subtotal = unit * BigInt(body.quantity);
    const discount = body.coupon_id
      ? await this.discount(db, buyerId, body.coupon_id, skill.category_id, subtotal + trip, lock)
      : 0n;
    const total = subtotal + trip - discount;
    if (total > maxBigint || subtotal + trip > maxBigint)
      throw new ApiError(40001, '订单金额超过范围');
    const rate = basisPoints(await setting(db, 'platform_fee_rate'));
    const snapshot = `${rate / 10000n}.${(rate % 10000n).toString().padStart(4, '0')}`;
    return {
      expertId: owner.user_id,
      skillId: skill.id,
      start,
      position,
      couponId: body.coupon_id,
      unit,
      subtotal,
      trip,
      tripDistanceFallback,
      discount,
      total,
      rate: snapshot,
    };
  }

  async lockCoupon(tx: Transaction<DB>, couponId: string, orderId: string) {
    const coupon = await tx
      .updateTable('user_coupons')
      .set({ status: 'locked', order_id: orderId })
      .where('id', '=', couponId)
      .where('status', '=', 'unused')
      .returning('id')
      .executeTakeFirst();
    if (!coupon) throw new ApiError(40901, '优惠券状态已变化');
  }

  private async fare(
    db: Kysely<DB>,
    expert: string,
    destination: Coordinates,
    radius: number | null,
  ) {
    const result = await sql<Coordinates>`
      select ST_Y(location::geometry) as lat, ST_X(location::geometry) as lng from user_locations
      where user_id = ${expert}
    `.execute(db);
    const origin = result.rows[0];
    if (!origin) throw new ApiError(40001, '达人尚未设置上门位置');
    const { meters, fallback } = await this.map.provider.getDrivingMeters(origin, destination);
    if (!Number.isSafeInteger(meters) || meters < 0) throw new Error('Invalid map distance');
    if (radius != null && meters > radius * 1000) throw new ApiError(40001, '位置超出上门范围');
    const rate = BigInt(await integerSetting(db, 'trip_fee_per_km'));
    return { trip: (BigInt(meters) * 2n * rate) / 1000n, tripDistanceFallback: fallback };
  }

  private async discount(
    db: Kysely<DB>,
    userId: string,
    couponId: string,
    category: number,
    amount: bigint,
    lock: boolean,
  ) {
    let query = db
      .selectFrom('user_coupons as uc')
      .innerJoin('coupon_templates as t', 't.id', 'uc.template_id')
      .select(['t.coupon_type', 't.value', 't.min_amount', 't.category_id'])
      .where('uc.id', '=', couponId)
      .where('uc.user_id', '=', userId)
      .where('uc.status', '=', 'unused')
      .where('uc.expires_at', '>', new Date())
      .where('t.is_enabled', '=', true);
    if (lock) query = query.forUpdate('uc');
    const coupon = await query.executeTakeFirst();
    if (
      !coupon ||
      amount < BigInt(coupon.min_amount) ||
      (coupon.category_id != null && coupon.category_id !== category)
    ) {
      throw new ApiError(40001, '优惠券不适用于本订单');
    }
    return couponDiscount(amount, coupon.coupon_type, BigInt(coupon.value));
  }

  private validId(id: string) {
    if (BigInt(id) > maxBigint) throw new ApiError(40001, '标识超出范围');
  }
}
