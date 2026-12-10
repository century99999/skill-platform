import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { DemandService } from '../modules/home/demands/demand.service';
import { BenefitsService } from '../modules/mine/benefits/benefits.service';
import { OrdersService } from '../modules/home/orders/orders.service';
import { ChannelReconciliation } from '../modules/home/channel-reconciliation';
import { ExternalFunds } from '../modules/home/external-funds';
import { jobConnection, jobPrefix } from './job-connection';

const queueName = 'order-maintenance';
const timeoutJob = 'order-timeouts';
const confirmJob = 'order-auto-confirm';
const couponsJob = 'expired-coupons';
const moneyJob = 'external-funds';
const reconciliationJob = 'channel-statements';

@Injectable()
export class OrderJobs implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(OrderJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly orders: OrdersService,
    private readonly demands: DemandService,
    private readonly benefits: BenefitsService,
    private readonly funds: ExternalFunds,
    private readonly reconciliation: ChannelReconciliation,
  ) {}

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test' || process.env.ORDER_JOBS_ENABLED === 'false') return;
    const connection = jobConnection();
    const prefix = jobPrefix();
    this.queue = new Queue(queueName, {
      prefix,
      connection: { ...connection, maxRetriesPerRequest: 1 },
    });
    this.queue.on('error', () => this.logger.error('Order maintenance queue unavailable'));
    await this.queue.setGlobalConcurrency(1);
    const options = {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 20,
      removeOnFail: 30,
    };
    await this.queue.upsertJobScheduler(
      timeoutJob,
      { every: 60000 },
      { name: timeoutJob, opts: options },
    );
    await this.queue.upsertJobScheduler(
      confirmJob,
      { every: 600000 },
      { name: confirmJob, opts: options },
    );
    await this.queue.upsertJobScheduler(
      couponsJob,
      { pattern: '15 3 * * *', tz: 'Asia/Shanghai' },
      { name: couponsJob, opts: options },
    );
    if (this.funds.active()) {
      await this.queue.upsertJobScheduler(
        moneyJob,
        { every: 15000 },
        {
          name: moneyJob,
          opts: options,
        },
      );
    }
    if (this.reconciliation.active()) {
      await this.queue.upsertJobScheduler(
        reconciliationJob,
        {
          pattern: '30 18 * * *',
          tz: 'Asia/Shanghai',
        },
        { name: reconciliationJob, opts: options },
      );
    }
    this.worker = new Worker(
      queueName,
      async ({ name }) => {
        if (name === timeoutJob) {
          await Promise.all([this.demands.sweep(), this.orders.sweepTimeouts()]);
        } else if (name === confirmJob) await this.orders.autoConfirm();
        else if (name === couponsJob) await this.benefits.expireCoupons();
        else if (name === moneyJob) await this.funds.runDue();
        else if (name === reconciliationJob) await this.reconciliation.daily();
      },
      { prefix, connection: { ...connection, maxRetriesPerRequest: null } },
    );
    this.worker.on('error', () => this.logger.error('Order maintenance worker unavailable'));
    this.worker.on('failed', () => this.logger.error('Order maintenance job failed'));
  }

  async waiting() {
    return (await this.queue?.getWaitingCount()) ?? 0;
  }

  async beforeApplicationShutdown() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
