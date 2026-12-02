import type { Server } from 'node:http';
import { Logger } from '@nestjs/common';
import { createApp } from './app';
import { flushErrorTracking, initErrorTracking } from './common/error-tracking';
import { StartupConfigError, validateProduction } from './common/production';
import { writeProductionLog } from './common/production-log';
import { closeAfterRequests } from './common/shutdown';

function startupError(message: string) {
  if (process.env.NODE_ENV === 'production')
    writeProductionLog('error', message, { context: 'Bootstrap' });
  else new Logger('Bootstrap').error(message);
}

async function main() {
  validateProduction();
  initErrorTracking();
  const app = await createApp();
  try {
    await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
  } catch (error) {
    await app.close();
    throw error;
  }

  const server = app.getHttpServer() as Server;
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await closeAfterRequests(server, () => app.close());
    await flushErrorTracking();
  };
  const stop = () =>
    void shutdown().catch(() => {
      startupError('API shutdown failed');
      process.exitCode = 1;
    });
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

void main().catch((error: unknown) => {
  startupError(
    error instanceof StartupConfigError
      ? error.message
      : 'API startup failed. Check the environment and service ports.',
  );
  process.exitCode = 1;
});
