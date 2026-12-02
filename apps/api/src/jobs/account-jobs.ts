import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { DeletionService } from '../modules/account/deletion.service';
import { jobConnection, jobPrefix } from './job-connection';

const queueName = 'account-maintenance';
const scheduleName = 'delete-expired-accounts';

@Injectable()
export class AccountJobs implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(AccountJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(private readonly deletions: DeletionService) {}

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test' || process.env.ACCOUNT_JOBS_ENABLED === 'false') return;
    const connection = jobConnection();
    const prefix = jobPrefix();
    this.queue = new Queue(queueName, {
      prefix,
      connection: { ...connection, maxRetriesPerRequest: 1 },
    });
    this.queue.on('error', () => this.logger.error('Account maintenance queue unavailable'));
    await this.queue.setGlobalConcurrency(1);
    await this.queue.upsertJobScheduler(
      scheduleName,
      { pattern: '0 3 * * *', tz: 'Asia/Shanghai' },
      {
        name: scheduleName,
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 30000 },
          removeOnComplete: 10,
          removeOnFail: 30,
        },
      },
    );
    this.worker = new Worker(
      queueName,
      async () => {
        const processed = await this.deletions.executeDue();
        this.logger.log(`Account deletion records processed: ${processed}`);
      },
      { prefix, connection: { ...connection, maxRetriesPerRequest: null } },
    );
    this.worker.on('error', () => this.logger.error('Account maintenance worker unavailable'));
    this.worker.on('failed', () => this.logger.error('Account maintenance job failed'));
  }

  async waiting() {
    return (await this.queue?.getWaitingCount()) ?? 0;
  }

  async beforeApplicationShutdown() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
