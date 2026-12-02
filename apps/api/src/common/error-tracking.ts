import * as sentry from '@sentry/node';
import type { ApiRequest } from './http';
import { redactLog } from './production-log';

export function initErrorTracking() {
  if (process.env.SENTRY_DSN) {
    sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.NODE_ENV,
      defaultIntegrations: false,
      sendDefaultPii: false,
    });
  }
}

export function trackUnhandled(error: unknown, request: ApiRequest) {
  if (!process.env.SENTRY_DSN) return;
  const safe = new Error('Unhandled API exception');
  if (error instanceof Error && error.stack) {
    const frames = error.stack
      .split('\n')
      .filter((line) => /^\s+at /.test(line))
      .slice(0, 15);
    safe.stack = [safe.toString(), ...frames.map(redactLog)].join('\n');
  }
  sentry.captureException(safe, { tags: { request_id: request.requestId } });
}

export async function flushErrorTracking() {
  if (process.env.SENTRY_DSN) await sentry.flush(2000);
}
