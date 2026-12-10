import { Injectable, Module } from '@nestjs/common';
import type { Selectable, Transaction, Updateable } from 'kysely';
import type { DB, Orders } from '../../../common/database.generated';
import { enqueuePush } from '../../../providers/push.provider';
import { ApiError } from '../../../common/http';
import { point, type Coordinates } from '../geo';
import type { OrderStatus } from './order.dto';

export const transitions: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  pending_payment: ['paid', 'cancelled'],
  paid: ['accepted', 'refunded', 'refunding', 'disputed'],
  accepted: ['in_service', 'refunding', 'disputed'],
  in_service: ['pending_confirm', 'disputed'],
  pending_confirm: ['completed', 'disputed'],
  completed: [],
  cancelled: [],
  refunding: ['refunded'],
  refunded: [],
  disputed: ['completed', 'refunded', 'refunding'],
};

export type Order = Selectable<Orders>;

export function assertTransition(from: string, to: OrderStatus) {
  if (!Object.hasOwn(transitions, from) || !transitions[from as OrderStatus].includes(to)) {
    throw new ApiError(40901, '当前订单状态不支持该操作');
  }
}

@Injectable()
export class OrderStateMachine {
  async initial(tx: Transaction<DB>, record: Order, actorId: string | null, note?: string) {
    await tx
      .insertInto('order_events')
      .values({
        order_id: record.id,
        to_status: record.status,
        actor_id: actorId,
        note: note ?? null,
      })
      .execute();
  }

  async transition(
    tx: Transaction<DB>,
    record: Order,
    to: OrderStatus,
    options: {
      actorId?: string | null;
      note?: string;
      location?: Coordinates;
      event?: {
        kind: 'arbitration_refund' | 'arbitration_release' | 'arbitration_partial';
        refund: bigint;
      };
      patch?: Omit<Updateable<Orders>, 'status'>;
    } = {},
  ) {
    assertTransition(record.status, to);
    const next = await tx
      .updateTable('orders')
      .set({
        ...options.patch,
        status: to,
        updated_at: new Date(),
      })
      .where('id', '=', record.id)
      .where('status', '=', record.status)
      .returningAll()
      .executeTakeFirst();
    if (!next) throw new ApiError(40901, '订单状态已变化');
    const event = await tx
      .insertInto('order_events')
      .values({
        order_id: record.id,
        from_status: record.status,
        to_status: to,
        actor_id: options.actorId ?? null,
        note: options.note ?? null,
        location: options.location ? point(options.location) : null,
        event_kind: options.event?.kind,
        refund_amount: options.event?.refund.toString(),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const recipient of [next.buyer_id, next.expert_id]) {
      if (recipient !== options.actorId)
        await enqueuePush(tx, `order:${event.id}:${recipient}`, recipient, 'order');
    }
    return next;
  }
}

@Module({ providers: [OrderStateMachine], exports: [OrderStateMachine] })
export class OrderStateModule {}
