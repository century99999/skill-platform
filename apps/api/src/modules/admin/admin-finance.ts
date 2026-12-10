import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../../common/database';
import { ApiError } from '../../common/http';
import { LedgerService } from '../../common/ledger';
import { centsForResponse } from '../../common/money';
import { makePage, readCursor } from '../../common/pagination';
import { OrderPayments } from '../home/orders/order-payments.service';
import { OrderStateMachine } from '../home/orders/order-state';
import { OrdersService, presentOrder } from '../home/orders/orders.service';
import { WalletService } from '../mine/wallet/wallet.service';
import { AdminAudit, type AdminActor } from './admin-audit';
import type { AdminDisputeDto, AdminListDto, AdminWithdrawalDto } from './admin.dto';

@Injectable()
export class AdminFinance {
  constructor(
    private readonly db: Database,
    private readonly audit: AdminAudit,
    private readonly ledger: LedgerService,
    private readonly payments: OrderPayments,
    private readonly states: OrderStateMachine,
    private readonly orders: OrdersService,
    private readonly wallet: WalletService,
  ) {}

  async listOrders(page: AdminListDto) {
    const scope = `admin:orders:${page.status ?? ''}:${page.q ?? ''}`;
    const cursor = readCursor(page.cursor, scope);
    let query = this.db.selectFrom('orders').selectAll();
    if (page.status) query = query.where('status', '=', page.status);
    if (page.q) query = query.where('order_no', '=', page.q.trim());
    if (cursor) query = query.where('id', '<', cursor.id);
    const limit = page.limit ?? 30;
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({ ...presentOrder(row), sort_key: row.id })),
      limit,
      scope,
    );
  }

  async disputes(page: AdminListDto) {
    const scope = `admin:disputes:${page.status ?? ''}`;
    const cursor = readCursor(page.cursor, scope);
    let query = this.db
      .selectFrom('disputes as d')
      .innerJoin('orders as o', 'o.id', 'd.order_id')
      .select([
        'd.id',
        'd.order_id',
        'd.reason',
        'd.evidence',
        'd.status',
        'd.resolution',
        'd.created_at',
        'o.order_no',
        'o.total_amount',
      ]);
    if (page.status) query = query.where('d.status', '=', page.status);
    if (cursor) query = query.where('d.id', '<', cursor.id);
    const limit = page.limit ?? 30;
    const rows = await query
      .orderBy('d.id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({
        ...row,
        total_amount: centsForResponse(row.total_amount),
        sort_key: row.id,
      })),
      limit,
      scope,
    );
  }

  arbitrate(actor: AdminActor, disputeId: string, dto: AdminDisputeDto) {
    const reason = dto.reason.trim();
    if (
      !reason ||
      (dto.outcome === 'partial' ? dto.refund_amount == null : dto.refund_amount != null)
    ) {
      throw new ApiError(40001, '请提供仲裁说明和相符的金额');
    }
    const action = `arbitrate_${dto.outcome}` as const;
    const status = {
      refund: 'resolved_refund',
      release: 'resolved_release',
      partial: 'resolved_partial',
    }[dto.outcome];
    return this.audit.run(actor, action, 'dispute', disputeId, async (tx) => {
      const found = await tx
        .selectFrom('disputes')
        .select('order_id')
        .where('id', '=', disputeId)
        .executeTakeFirst();
      if (!found) throw new ApiError(40001, '纠纷不存在');
      const order = await tx
        .selectFrom('orders')
        .selectAll()
        .where('id', '=', found.order_id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const dispute = await tx
        .selectFrom('disputes')
        .select('status')
        .where('id', '=', disputeId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (dispute.status !== 'open' || order.status !== 'disputed')
        throw new ApiError(40901, '纠纷已处理');

      const amount =
        dto.outcome === 'refund' ? BigInt(order.total_amount) : BigInt(dto.refund_amount ?? 0);
      let settled;
      if (dto.outcome === 'refund') {
        const refunded = await this.payments.refund(tx, order, amount, reason);
        settled = presentOrder(
          await this.states.transition(tx, order, refunded ? 'refunded' : 'refunding', {
            actorId: actor.id,
            note: '后台仲裁全额退款',
            event: { kind: 'arbitration_refund', refund: amount },
          }),
        );
      } else {
        settled = await this.orders.complete(tx, order, actor.id, {
          kind: dto.outcome === 'partial' ? 'arbitration_partial' : 'arbitration_release',
          refund: amount,
          reason,
        });
      }
      await tx
        .updateTable('disputes')
        .set({ status, resolution: reason, resolved_by: actor.id })
        .where('id', '=', disputeId)
        .where('status', '=', 'open')
        .execute();
      return {
        id: disputeId,
        status,
        refund_amount: centsForResponse(amount.toString()),
        order: settled,
      };
    });
  }

  async withdrawals(page: AdminListDto) {
    const scope = `admin:withdrawals:${page.status ?? ''}`;
    const cursor = readCursor(page.cursor, scope);
    let query = this.db
      .selectFrom('withdrawals')
      .select([
        'id',
        'withdraw_no',
        'user_id',
        'channel',
        'status',
        'amount',
        'service_charge',
        'actual_amount',
        'reject_reason',
        'created_at',
        'finished_at',
      ]);
    if (page.status) query = query.where('status', '=', page.status);
    if (cursor) query = query.where('id', '<', cursor.id);
    const limit = page.limit ?? 30;
    const rows = await query
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({
        ...row,
        amount: centsForResponse(row.amount),
        service_charge: centsForResponse(row.service_charge),
        actual_amount: centsForResponse(row.actual_amount),
        sort_key: row.id,
      })),
      limit,
      scope,
    );
  }

  reviewWithdrawal(actor: AdminActor, id: string, dto: AdminWithdrawalDto) {
    if (['rejected', 'failed'].includes(dto.status) && !dto.reason?.trim())
      throw new ApiError(40001, '请填写处理原因');
    return this.audit.run(actor, `withdraw_${dto.status}`, 'withdrawal', id, (tx) =>
      this.wallet.changeStatusIn(tx, id, dto.status, actor.id, dto.reason),
    );
  }

  async reconciliation(limit: number, orderId?: string) {
    const [orders, discrepancies, channelRuns, channelDifferences, manualOperations] =
      await Promise.all([
        this.ledger.reconcileOrders(orderId, limit),
        this.ledger.reconcile(),
        this.db
          .selectFrom('channel_reconciliation_runs')
          .select([
            'channel',
            'status',
            'report_rows',
            'differences',
            'checked_at',
            sql<string>`report_day::text`.as('report_day'),
          ])
          .orderBy('report_day', 'desc')
          .orderBy('channel')
          .limit(limit)
          .execute(),
        this.db
          .selectFrom('channel_reconciliation_differences')
          .select([
            'channel',
            'kind',
            'reference',
            'reason',
            'local_value',
            'provider_value',
            sql<string>`report_day::text`.as('report_day'),
          ])
          .orderBy('report_day', 'desc')
          .orderBy('channel')
          .orderBy('reference')
          .limit(limit)
          .execute(),
        this.db
          .selectFrom('external_payment_operations')
          .select(['operation_no', 'kind', 'order_id', 'attempts', 'status', 'created_at'])
          .where('status', '=', 'manual')
          .orderBy('created_at', 'desc')
          .limit(limit)
          .execute(),
      ]);
    return {
      orders,
      discrepancies,
      channel_runs: channelRuns,
      channel_differences: channelDifferences,
      manual_operations: manualOperations,
    };
  }

  retryOperation(actor: AdminActor, number: string) {
    if (!/^[rs]_(?:order|demand)_[1-9]\d{0,18}$/.test(number))
      throw new ApiError(40001, '渠道操作编号无效');
    return this.audit.run(
      actor,
      'retry_external_funds',
      'payment_operation',
      number,
      async (tx) => {
        const changed = await tx
          .updateTable('external_payment_operations')
          .set({ status: 'pending', attempts: 0, next_attempt_at: new Date() })
          .where('operation_no', '=', number)
          .where('status', '=', 'manual')
          .returning('operation_no')
          .executeTakeFirst();
        if (!changed) throw new ApiError(40901, '该渠道操作无需人工重试');
        return changed;
      },
    );
  }

  async iap(page: AdminListDto) {
    const scope = `admin:iap:${page.status ?? ''}`;
    const cursor = readCursor(page.cursor, scope);
    let query = this.db
      .selectFrom('iap_transactions as i')
      .leftJoin('wallet_ledger as l', (join) =>
        join
          .onRef('l.biz_id', '=', 'i.id')
          .on('l.biz_type', '=', 'iap')
          .on('l.account', '=', 'coin')
          .onRef('l.user_id', '=', 'i.user_id')
          .on('l.purpose', 'in', ['coin_refund', 'coin_recharge']),
      )
      .select([
        'i.id',
        'i.user_id',
        'i.transaction_id',
        'i.product_id',
        'i.product_type',
        'i.status',
        'i.credited_coins',
        'i.purchased_at',
        'i.expires_at',
      ])
      .select([
        sql<string>`coalesce(sum(l.change), 0)::text`.as('net_coins'),
        sql<boolean>`coalesce(sum(l.change), 0) = case when i.status = 'verified' and i.product_type = 'coin'
          then i.credited_coins else 0 end`.as('consistent'),
      ])
      .groupBy('i.id');
    if (page.status) query = query.where('i.status', '=', page.status);
    if (cursor) query = query.where('i.id', '<', cursor.id);
    const limit = page.limit ?? 30;
    const rows = await query
      .orderBy('i.id', 'desc')
      .limit(limit + 1)
      .execute();
    return makePage(
      rows.map((row) => ({ ...row, sort_key: row.id })),
      limit,
      scope,
    );
  }

  exportLedger(actor: AdminActor, kind: 'platform' | 'wallet') {
    return this.audit.run(actor, 'export_ledger', kind, 'export', async (tx) => {
      const cell = (value: unknown) => {
        const text = String(value ?? '');
        const protectedText =
          /^[=+@\t\r]/.test(text) || (/^-/.test(text) && !/^-\d+$/.test(text)) ? `'${text}` : text;
        return `"${protectedText.replaceAll('"', '""')}"`;
      };
      const rows =
        kind === 'platform'
          ? await tx
              .selectFrom('platform_income_ledger')
              .selectAll()
              .orderBy('order_id', 'desc')
              .limit(5001)
              .execute()
          : await tx
              .selectFrom('wallet_ledger as ledger')
              .leftJoin('demands as d', (join) =>
                join.onRef('d.id', '=', 'ledger.biz_id').on('ledger.biz_type', '=', 'demand'),
              )
              .leftJoin('orders as o', (join) =>
                join.onRef('o.id', '=', 'ledger.biz_id').on('ledger.biz_type', '=', 'order'),
              )
              .select([
                'ledger.id',
                'ledger.account',
                'ledger.change',
                'ledger.balance_after',
                'ledger.purpose',
                'ledger.biz_type',
                'ledger.biz_id',
                'ledger.created_at',
                sql<string | null>`case
                  when (d.is_anonymous and d.publisher_id = ledger.user_id)
                    or (o.buyer_anonymous and o.buyer_id = ledger.user_id) then null
                  else ledger.user_id::text end`.as('user_id'),
              ])
              .orderBy('ledger.id', 'desc')
              .limit(5001)
              .execute();
      const headers =
        kind === 'platform'
          ? ['order_id', 'amount', 'created_at']
          : [
              'id',
              'user_id',
              'account',
              'change',
              'balance_after',
              'purpose',
              'biz_type',
              'biz_id',
              'created_at',
            ];
      const lines = rows.slice(0, 5000).map((row) =>
        headers
          .map((key) => {
            const value = (row as Record<string, unknown>)[key];
            return cell(value instanceof Date ? value.toISOString() : value);
          })
          .join(','),
      );
      return { csv: [headers.join(','), ...lines].join('\n'), truncated: rows.length > 5000 };
    });
  }
}
