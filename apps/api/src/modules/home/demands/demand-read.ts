import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../../../common/database';
import { hashField } from '../../../common/field-crypto';
import { ApiError } from '../../../common/http';
import { centsForResponse } from '../../../common/money';
import { makePage, readCursor } from '../../../common/pagination';
import { allowInteraction, withoutBlocks } from '../../../common/relationships';
import { point, readCoordinates } from '../geo';
import type { DemandPageDto } from './demand.dto';
import { presentApplication, presentDemand } from './demand-view';

@Injectable()
export class DemandRead {
  constructor(private readonly db: Database) {}

  async list(viewer: string | undefined, body: DemandPageDto) {
    const mode = body.scope ?? 'city';
    if (mode === 'mine' && !viewer) throw new ApiError(40101, '请先登录');
    const profile = viewer
      ? await this.db
          .selectFrom('users')
          .select('city_code')
          .where('id', '=', viewer)
          .executeTakeFirst()
      : undefined;
    const city = body.city_code ?? profile?.city_code;
    const coords =
      mode === 'nearby'
        ? (readCoordinates(body) ?? (viewer ? await this.location(viewer) : undefined))
        : undefined;
    if (mode === 'nearby' && !coords) throw new ApiError(40001, '附近需求需要经纬度');
    const radius = mode === 'nearby' ? (body.radius_km ?? 10) : undefined;
    const scope = hashField(
      'paging',
      JSON.stringify(['demands', mode, viewer, city, coords, radius, body.category_id]),
    );
    const cursor = readCursor(body.cursor, scope);
    const limit = body.limit ?? 20;
    let query = this.db
      .selectFrom('demands as d')
      .innerJoin('users as u', 'u.id', 'd.publisher_id')
      .selectAll('d');
    if (mode === 'mine') {
      query = query.where('d.publisher_id', '=', viewer!);
    } else {
      query = query
        .where('d.status', '=', 'open')
        .where('d.expires_at', '>', new Date())
        .where('u.status', '=', 'active')
        .where(withoutBlocks(viewer, sql.ref('d.publisher_id')));
      if (mode === 'city' && city) query = query.where('d.city_code', '=', city);
      if (coords && radius)
        query = query.where(
          sql<boolean>`ST_DWithin(d.location, ${point(coords)}, ${radius * 1000})`,
        );
    }
    if (body.category_id) query = query.where('d.category_id', '=', body.category_id);
    if (cursor) query = query.where('d.id', '<', cursor.id);
    const rows = await query
      .orderBy('d.id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({ ...presentDemand(row, viewer), sort_key: row.id })),
      limit,
      scope,
    );
  }

  async detail(viewer: string | undefined, id: string) {
    const demand = await this.get(id);
    const own = viewer === demand.publisher_id;
    if (viewer && !own) await allowInteraction(this.db, viewer, demand.publisher_id);
    const apps = this.db.selectFrom('demand_applications').selectAll().where('demand_id', '=', id);
    const ownApplication =
      viewer && !own ? await apps.where('expert_id', '=', viewer).executeTakeFirst() : undefined;
    if (
      !own &&
      (demand.status !== 'open' || demand.expires_at <= new Date()) &&
      ownApplication?.status !== 'chosen'
    ) {
      throw new ApiError(40001, '需求不可查看');
    }
    const applications = own
      ? await apps.orderBy('id', 'desc').execute()
      : ownApplication
        ? [ownApplication]
        : [];
    const linkedOrder =
      own || ownApplication?.status === 'chosen'
        ? await this.db
            .selectFrom('orders')
            .select('id')
            .where('source', '=', 'demand')
            .where('demand_id', '=', id)
            .executeTakeFirst()
        : undefined;
    return {
      ...presentDemand(demand, viewer, true),
      applications: applications.map(presentApplication),
      order_id: linkedOrder?.id ?? null,
    };
  }

  async closePreview(user: string, id: string) {
    const row = await this.get(id);
    if (row.publisher_id !== user) throw new ApiError(40302, '无权管理该需求');
    const payment = await this.db
      .selectFrom('payments')
      .select(['amount', 'channel'])
      .where('biz_type', '=', 'demand')
      .where('biz_id', '=', id)
      .where('status', '=', 'succeeded')
      .executeTakeFirst();
    const refundable = row.status === 'open' && payment;
    return {
      id,
      status: row.status,
      can_close: row.status === 'open' || row.status === 'pending_payment',
      refund_amount: refundable ? centsForResponse(payment.amount) : 0,
      refund_channel: refundable ? payment.channel : null,
      reason: refundable
        ? '预付款将全额原路退回'
        : row.status === 'pending_payment'
          ? '未支付，无需退款'
          : '当前状态不能关闭需求',
    };
  }

  private async location(viewer: string) {
    const result = await sql<{
      lat: number;
      lng: number;
    }>`select ST_Y(location::geometry) as lat, ST_X(location::geometry) as lng from user_locations where user_id = ${viewer}`.execute(
      this.db,
    );
    return result.rows[0];
  }

  private async get(id: string) {
    const row = await this.db
      .selectFrom('demands')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw new ApiError(40001, '需求不存在');
    return row;
  }
}
