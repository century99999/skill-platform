import { Injectable } from '@nestjs/common';
import type { Selectable, Transaction } from 'kysely';
import type { DB, Demands } from '../../../common/database.generated';
import { ApiError } from '../../../common/http';

export type Demand = Selectable<Demands>;
export type DemandStatus =
  'pending_payment' | 'open' | 'chosen' | 'completed' | 'closed' | 'expired';
export const demandTransitions: Readonly<Record<DemandStatus, readonly DemandStatus[]>> = {
  pending_payment: ['open', 'closed'],
  open: ['chosen', 'closed', 'expired'],
  chosen: ['completed'],
  completed: [],
  closed: [],
  expired: [],
};

export function assertDemandTransition(from: string, to: DemandStatus) {
  if (
    !Object.hasOwn(demandTransitions, from) ||
    !demandTransitions[from as DemandStatus].includes(to)
  ) {
    throw new ApiError(40901, '当前需求状态不支持该操作');
  }
}

@Injectable()
export class DemandStateMachine {
  async transition(tx: Transaction<DB>, demand: Demand, to: DemandStatus, reason?: string) {
    assertDemandTransition(demand.status, to);
    const result = await tx
      .updateTable('demands')
      .set({ status: to, close_reason: reason ?? null })
      .where('id', '=', demand.id)
      .where('status', '=', demand.status)
      .returningAll()
      .executeTakeFirst();
    if (!result) throw new ApiError(40901, '需求状态已变化');
    return result;
  }
}
