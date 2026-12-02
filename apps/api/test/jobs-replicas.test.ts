import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import { expect, it, vi } from 'vitest';

const load = createRequire(import.meta.url);
const { createApp } = load('../dist/app.js') as typeof import('../src/app');
const { jobConnection } = load(
  '../dist/jobs/job-connection.js',
) as typeof import('../src/jobs/job-connection');
const { DeletionService } = load(
  '../dist/modules/account/deletion.service.js',
) as typeof import('../src/modules/account/deletion.service');
const { DemandService } = load(
  '../dist/modules/home/demands/demand.service.js',
) as typeof import('../src/modules/home/demands/demand.service');
const { OrdersService } = load(
  '../dist/modules/home/orders/orders.service.js',
) as typeof import('../src/modules/home/orders/orders.service');
const { BenefitsService } = load(
  '../dist/modules/mine/benefits/benefits.service.js',
) as typeof import('../src/modules/mine/benefits/benefits.service');

it('two API replicas claim each maintenance scheduler run once', async () => {
  const prefix = `maintenance-test-${randomUUID()}`;
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('BULLMQ_PREFIX', prefix);
  vi.stubEnv('ACCOUNT_JOBS_ENABLED', 'true');
  vi.stubEnv('ORDER_JOBS_ENABLED', 'true');
  const connection = { ...jobConnection(), maxRetriesPerRequest: 1 };
  const account = new Queue('account-maintenance', { connection, prefix });
  const order = new Queue('order-maintenance', { connection, prefix });
  const queues = [
    { queue: account, names: ['delete-expired-accounts'] },
    { queue: order, names: ['order-timeouts', 'order-auto-confirm', 'expired-coupons'] },
  ];
  const apps: INestApplication[] = [];
  const calls = new Map<string, number>();
  const count = (id: string) => async () => {
    calls.set(id, (calls.get(id) ?? 0) + 1);
    return 0;
  };
  try {
    for (let i = 0; i < 2; i++) {
      const app = await createApp();
      apps.push(app);
      vi.spyOn(app.get(DeletionService), 'executeDue').mockImplementation(
        count('delete-expired-accounts'),
      );
      vi.spyOn(app.get(DemandService), 'sweep').mockImplementation(count('demands'));
      vi.spyOn(app.get(OrdersService), 'sweepTimeouts').mockImplementation(count('order-timeouts'));
      vi.spyOn(app.get(OrdersService), 'autoConfirm').mockImplementation(
        count('order-auto-confirm'),
      );
      vi.spyOn(app.get(BenefitsService), 'expireCoupons').mockImplementation(
        count('expired-coupons'),
      );
    }
    await Promise.all(apps.map((app) => app.init()));
    for (const { queue, names } of queues) {
      expect(await queue.getJobSchedulersCount()).toBe(names.length);
      for (const name of names) {
        await queue.upsertJobScheduler(name, { every: 800 }, { name });
      }
    }

    const expected = queues.flatMap(({ names }) => names);
    for (let i = 0; i < 100 && !expected.every((name) => (calls.get(name) ?? 0) >= 2); i++)
      await wait(40);
    for (const name of expected) expect(calls.get(name)).toBeGreaterThanOrEqual(2);
    for (const { queue, names } of queues) {
      for (const name of names) await queue.removeJobScheduler(name);
    }
    await Promise.all(apps.splice(0).map((app) => app.close()));
    const completed = (
      await Promise.all(queues.map(({ queue }) => queue.getJobs('completed')))
    ).flat();
    for (const name of expected) {
      const runs = completed.filter((job) => job.name === name);
      expect(new Set(runs.map((job) => job.id)).size).toBe(calls.get(name));
    }
    expect(calls.get('demands')).toBe(calls.get('order-timeouts'));
  } finally {
    try {
      await Promise.all(apps.map((app) => app.close()));
      await Promise.all(queues.map(({ queue }) => queue.obliterate({ force: true })));
    } finally {
      await Promise.all(queues.map(({ queue }) => queue.close()));
      vi.unstubAllEnvs();
    }
  }
});
