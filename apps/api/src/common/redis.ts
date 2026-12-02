import { Global, Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { requiredEnv } from './env';

@Injectable()
export class RedisConnection extends Redis implements OnApplicationShutdown {
  constructor() {
    super(requiredEnv('REDIS_URL'), {
      lazyConnect: true,
      connectTimeout: 3000,
      maxRetriesPerRequest: 1,
    });
    const logger = new Logger(RedisConnection.name);
    this.on('error', () => logger.warn('Redis connection unavailable'));
  }

  onApplicationShutdown() {
    this.disconnect();
  }
}

@Global()
@Module({ providers: [RedisConnection], exports: [RedisConnection] })
export class RedisModule {}
