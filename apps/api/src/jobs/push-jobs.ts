import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { Database } from '../common/database';
import { PushNotifications, type PushKind } from '../providers/push.provider';
import { jobConnection, jobPrefix } from './job-connection';

const name = 'push-delivery';
const maximumAgeMs = 6 * 60 * 60 * 1000;

@Injectable()
export class PushJobs implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(PushJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: Database,
    private readonly push: PushNotifications,
  ) {}

  async onApplicationBootstrap() {
    if (!this.push.provider || process.env.NODE_ENV === 'test') return;
    const connection = jobConnection();
    const prefix = jobPrefix();
    this.queue = new Queue(name, {
      prefix,
      connection: { ...connection, maxRetriesPerRequest: 1 },
    });
    this.queue.on('error', () => this.logger.error('Push delivery queue unavailable'));
    await this.queue.setGlobalConcurrency(1);
    await this.queue.upsertJobScheduler(
      name,
      { every: 10000 },
      {
        name,
        opts: { removeOnComplete: 10, removeOnFail: 20 },
      },
    );
    this.worker = new Worker(name, () => this.deliver(), {
      prefix,
      connection: { ...connection, maxRetriesPerRequest: null },
    });
    this.worker.on('error', () => this.logger.error('Push delivery worker unavailable'));
    this.worker.on('failed', () => this.logger.error('Push delivery job failed'));
  }

  async deliver(now = new Date()) {
    const provider = this.push.provider;
    if (!provider) return;
    const stale = new Date(+now - maximumAgeMs);
    await this.db
      .updateTable('push_outbox')
      .set({ status: 'failed' })
      .where('status', '=', 'pending')
      .where('created_at', '<=', stale)
      .execute();
    await this.db
      .deleteFrom('push_outbox')
      .where('status', 'in', ['sent', 'skipped'])
      .where('created_at', '<', new Date(+now - 7 * 86400000))
      .execute();
    const items = await this.db
      .selectFrom('push_outbox')
      .selectAll()
      .where('status', '=', 'pending')
      .where('next_try_at', '<=', now)
      .orderBy('next_try_at')
      .orderBy('event_key')
      .limit(25)
      .execute();
    for (const item of items) {
      const key = item.event_key;
      try {
        if (item.user_id && !(await this.enabled(item.user_id, item.kind === 'message'))) {
          await this.complete(key, 'skipped');
          continue;
        }
        // Store the provider's deduplication ID before the first possible delivery.
        let cid = item.cid;
        if (cid === null) {
          const allocated = await provider.allocateId();
          await this.db
            .updateTable('push_outbox')
            .set({ cid: allocated })
            .where('event_key', '=', key)
            .where('cid', 'is', null)
            .execute();
          const fresh = await this.db
            .selectFrom('push_outbox')
            .select('cid')
            .where('event_key', '=', key)
            .executeTakeFirst();
          cid = fresh?.cid ?? null;
        }
        if (!cid) continue;
        const result = await provider.deliver(item.kind as PushKind, item.user_id, cid);
        await this.complete(key, result);
      } catch {
        const attempts = item.attempts + 1;
        const next = new Date(+now + Math.min(60000 * 2 ** attempts, 3600000));
        await this.db
          .updateTable('push_outbox')
          .set({ attempts, next_try_at: next, ...(attempts >= 6 ? { status: 'failed' } : {}) })
          .where('event_key', '=', key)
          .where('status', '=', 'pending')
          .execute();
        if (attempts >= 6) this.logger.warn('Push delivery requires review');
      }
    }
  }

  private async enabled(user: string, message: boolean) {
    const row = await this.db
      .selectFrom('users')
      .leftJoin('user_settings as s', 's.user_id', 'users.id')
      .select(['s.notify_message', 's.notify_order'])
      .where('users.id', '=', user)
      .where('users.status', '=', 'active')
      .executeTakeFirst();
    return row && (message ? row.notify_message : row.notify_order) !== false;
  }

  private async complete(key: string, status: 'sent' | 'skipped') {
    await this.db
      .updateTable('push_outbox')
      .set({ status })
      .where('event_key', '=', key)
      .where('status', '=', 'pending')
      .execute();
  }

  async beforeApplicationShutdown() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
