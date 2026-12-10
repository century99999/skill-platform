import { Injectable } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { Database } from '../../common/database';
import type { DB } from '../../common/database.generated';

export type AdminRole = 'super_admin' | 'reviewer' | 'finance' | 'support';
export type AdminActor = {
  id: string;
  username: string;
  role: AdminRole;
  sessionId: string;
  requestId: string;
};
type AuditAction =
  | 'login'
  | 'logout'
  | 'moderate'
  | 'ban'
  | 'unban'
  | 'view_identity'
  | 'arbitrate_refund'
  | 'arbitrate_release'
  | 'arbitrate_partial'
  | 'withdraw_approved'
  | 'withdraw_rejected'
  | 'withdraw_paying'
  | 'withdraw_succeeded'
  | 'withdraw_failed'
  | 'catalog_create'
  | 'catalog_update'
  | 'report_resolve'
  | 'export_ledger'
  | 'retry_external_funds';

@Injectable()
export class AdminAudit {
  constructor(private readonly db: Database) {}

  async record(
    tx: Transaction<DB>,
    actor: Pick<AdminActor, 'id' | 'requestId'>,
    action: AuditAction,
    resource: string,
    target: string,
  ) {
    await tx
      .insertInto('admin_audit_logs')
      .values({
        admin_id: actor.id,
        action,
        resource,
        target_id: target.replace(/\d{17}[\dXx]/g, '[masked]'),
        request_id: actor.requestId,
      })
      .execute();
  }

  run<T>(
    actor: AdminActor,
    action: AuditAction,
    resource: string,
    target: string,
    operation: (tx: Transaction<DB>) => Promise<T>,
  ) {
    return this.db.transaction().execute(async (tx) => {
      const result = await operation(tx);
      await this.record(tx, actor, action, resource, target);
      return result;
    });
  }
}
