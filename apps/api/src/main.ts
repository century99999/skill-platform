import { Logger } from '@nestjs/common';
import { createApp } from './app';

async function main() {
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
}

void main().catch(() => {
  new Logger('Bootstrap').error('API startup failed. Check the environment and service ports.');
  process.exitCode = 1;
});
