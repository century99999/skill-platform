import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Injectable, Module, NotFoundException, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
import { AccountJobs } from '../jobs/account-jobs';
import { OrderJobs } from '../jobs/order-jobs';
import { Database } from './database';
import type { ApiRequest } from './http';

const paymentCallback =
  /^\/api\/v1\/payments\/(?:notify\/(wechat|alipay)|(wechat|alipay)\/notify)\/?$/;
const localAddress =
  /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:)/i;

@Injectable()
export class ApiMetrics {
  readonly registry = new Registry();
  private readonly requests = new Counter({
    name: 'skill_http_requests_total',
    help: 'HTTP requests including failed requests',
    labelNames: ['method', 'route', 'status'] as const,
    registers: [this.registry],
  });
  private readonly timings = new Histogram({
    name: 'skill_http_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route'] as const,
    buckets: [0.01, 0.05, 0.1, 0.3, 0.8, 1.5, 3, 10],
    registers: [this.registry],
  });
  private readonly failures = new Counter({
    name: 'skill_payment_callback_failures_total',
    help: 'Rejected or failed payment callbacks',
    labelNames: ['channel'] as const,
    registers: [this.registry],
  });
  private readonly backlog = new Gauge({
    name: 'skill_queue_backlog_jobs',
    help: 'Jobs waiting for an available worker',
    labelNames: ['queue'] as const,
    registers: [this.registry],
  });

  private readonly channelDifferences = new Gauge({
    name: 'skill_channel_reconciliation_differences',
    help: 'Unresolved differences in the most recent statement for each payment channel',
    labelNames: ['channel'] as const,
    registers: [this.registry],
  });

  reconciled(channel: string, differences: number) {
    this.channelDifferences.set({ channel }, differences);
  }

  observe(request: ApiRequest, route: string, status: number, milliseconds: number) {
    this.requests.inc({ method: request.method, route, status: String(status) });
    this.timings.observe({ method: request.method, route }, milliseconds / 1000);
    const callback = paymentCallback.exec(request.path);
    if (callback && status >= 400) this.failures.inc({ channel: callback[1] ?? callback[2] });
  }

  waiting(queue: string, count: number) {
    this.backlog.set({ queue }, count);
  }
}

@Controller('metrics')
export class MetricsController {
  constructor(
    private readonly metrics: ApiMetrics,
    private readonly account: AccountJobs,
    private readonly order: OrderJobs,
    private readonly db: Database,
  ) {}

  @Get()
  async scrape(@Req() req: ApiRequest, @Res() res: Response) {
    const address = (req.ip ?? req.socket.remoteAddress ?? '').replace(/^::ffff:/i, '');
    const expected = Buffer.from(process.env.METRICS_TOKEN ?? '');
    const supplied = Buffer.from(req.get('authorization')?.replace(/^Bearer /, '') ?? '');
    if (
      !localAddress.test(address) ||
      expected.length < 32 ||
      supplied.length !== expected.length ||
      !timingSafeEqual(expected, supplied)
    )
      throw new NotFoundException();

    const counts = await Promise.allSettled([this.account.waiting(), this.order.waiting()]);
    for (const [index, name] of ['account-maintenance', 'order-maintenance'].entries()) {
      const result = counts[index];
      this.metrics.waiting(name, result.status === 'fulfilled' ? result.value : NaN);
    }
    const latest = await this.db
      .selectFrom('channel_reconciliation_runs')
      .distinctOn('channel')
      .select(['channel', 'differences'])
      .orderBy('channel')
      .orderBy('report_day', 'desc')
      .execute();
    for (const row of latest) this.metrics.reconciled(row.channel, row.differences);
    res
      .set('Cache-Control', 'no-store')
      .type(this.metrics.registry.contentType)
      .send(await this.metrics.registry.metrics());
  }
}

@Module({ providers: [ApiMetrics], exports: [ApiMetrics] })
export class TelemetryModule {}
