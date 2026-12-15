import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../jobs/queues';

/**
 * Fixed-window counter in Redis: shared by every API server (a counter in
 * memory would give each server its own limit). Phase 8 does rate limiting
 * properly; this is the core idea.
 */
@Injectable()
export class RateLimiterService {
  private readonly prefix: string;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService,
  ) {
    this.prefix = `${config.getOrThrow<string>('QUEUE_PREFIX')}:rate`;
  }

  /** Counts one hit; false when this one is over the limit. */
  async hit(
    name: string,
    id: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    const key = `${this.prefix}:${name}:${id}`;
    const [[, count]] = (await this.redis
      .multi()
      .incr(key)
      .expire(key, windowSeconds, 'NX') // the window starts at the first hit
      .exec()) as [[Error | null, number]];
    return count <= limit;
  }
}
