import {
  Global,
  Inject,
  Module,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { CACHE_REDIS } from './cache.constants';
import { CacheService } from './cache.service';

/**
 * The cache has its OWN Redis connection, set to fail fast: when Redis is
 * down, a cache call errors at once (we then ask MongoDB) instead of queueing
 * the command and making the shopper wait. The queues keep their own
 * patient connection.
 */
@Global()
@Module({
  providers: [
    {
      provide: CACHE_REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new Redis(config.getOrThrow<string>('REDIS_URL'), {
          enableOfflineQueue: false, // disconnected -> error now, not later
          maxRetriesPerRequest: 0,
          commandTimeout: 200, // a stuck Redis must not slow every page
        }),
    },
    CacheService,
  ],
  exports: [CacheService, CACHE_REDIS],
})
export class CacheModule implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(CACHE_REDIS) private readonly redis: Redis) {}

  /**
   * Give the connection up to 2 s to be ready, so the first requests use
   * the cache. If Redis is down, start anyway: the app works without it.
   */
  async onModuleInit() {
    if (this.redis.status === 'ready') return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2_000);
      this.redis.once('ready', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  onApplicationShutdown() {
    this.redis.disconnect();
  }
}
