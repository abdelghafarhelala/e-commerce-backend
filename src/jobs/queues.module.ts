import { BullModule } from '@nestjs/bullmq';
import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { RateLimiterService } from '../common/rate-limit/rate-limiter.service';
import { ConfigService } from '@nestjs/config';
import { ALL_QUEUES, APP_ROLE, REDIS_CLIENT, type AppRole } from './queues';

/**
 * Redis connection + every queue, available everywhere (@Global): any module
 * can add jobs with @InjectQueue(name). Running them is JobProcessor's call.
 */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: { url: config.getOrThrow<string>('REDIS_URL') },
        prefix: config.getOrThrow<string>('QUEUE_PREFIX'),
        defaultJobOptions: {
          // Retries: 1 try + 5 retries, waiting 5s, 10s, 20s, 40s, 80s
          // (+/- 20% jitter, so thousands of jobs don't retry in the same second).
          attempts: 6,
          backoff: {
            type: 'exponential',
            delay: Number(config.getOrThrow('JOB_BACKOFF_MS')),
            jitter: 0.2,
          },
          // History: a week of finished jobs; failed jobs are kept until a
          // human looks at them (they are our dead letters).
          removeOnComplete: { age: 7 * 24 * 3600, count: 10_000 },
          removeOnFail: false,
        },
      }),
    }),
    BullModule.registerQueue(...ALL_QUEUES.map((name) => ({ name }))),
  ],
  providers: [
    {
      provide: APP_ROLE,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.getOrThrow<AppRole>('APP_ROLE'),
    },
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new Redis(config.getOrThrow<string>('REDIS_URL')),
    },
    RateLimiterService,
  ],
  exports: [BullModule, APP_ROLE, REDIS_CLIENT, RateLimiterService],
})
export class QueuesModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown() {
    await this.redis.quit();
  }
}
