import { Injectable } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import { RateLimiterService } from './rate-limiter.service';

/**
 * Where @nestjs/throttler keeps its counters. Its default is the memory of
 * ONE process; this puts them in Redis, shared by every API server.
 * Over the limit, the client waits until the window ends (fixed window), so
 * `blockDuration` isn't used.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly rateLimiter: RateLimiterService) {}

  async increment(
    key: string,
    ttlMs: number,
    limit: number,
    _blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const { allowed, count, retryAfter } = await this.rateLimiter.consume(
      `route:${throttlerName}`,
      key,
      limit,
      Math.ceil(ttlMs / 1000),
    );
    return {
      totalHits: count,
      timeToExpire: retryAfter,
      isBlocked: !allowed,
      timeToBlockExpire: allowed ? 0 : retryAfter,
    };
  }
}
