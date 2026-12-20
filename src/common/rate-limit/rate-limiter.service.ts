import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../../jobs/queues';

export interface RateLimitResult {
  /** False when this hit is over the limit. */
  allowed: boolean;
  /** Hits in the current window, this one included. */
  count: number;
  /** Seconds until the window ends and the counter starts again. */
  retryAfter: number;
}

/**
 * Fixed-window counters in Redis, shared by every API server (counters in
 * memory would give each server its own limit, so 3 servers = 3x the limit).
 * A "window" starts at the first hit and lasts `windowSeconds`; at its end
 * Redis deletes the key and counting starts from 0 again.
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

  /** Counts one hit (one round trip: add 1, start the window, read its end). */
  async consume(
    name: string,
    id: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    const key = this.key(name, id);
    const [[, count], , [, ttlMs]] = (await this.redis
      .multi()
      .incr(key)
      .pexpire(key, windowSeconds * 1000, 'NX') // the window starts at the first hit
      .pttl(key)
      .exec()) as [[null, number], [null, number], [null, number]];
    return {
      allowed: count <= limit,
      count,
      retryAfter: secondsLeft(ttlMs, windowSeconds),
    };
  }

  /** Counts one hit; false when this one is over the limit. */
  async hit(
    name: string,
    id: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    return (await this.consume(name, id, limit, windowSeconds)).allowed;
  }

  /**
   * Reads without counting: is this counter already at its limit?
   * Returns the seconds to wait, or 0 when not blocked.
   */
  async blockedFor(name: string, id: string, limit: number): Promise<number> {
    const key = this.key(name, id);
    const [[, count], [, ttlMs]] = (await this.redis
      .multi()
      .get(key)
      .pttl(key)
      .exec()) as [[null, string | null], [null, number]];
    return Number(count ?? 0) >= limit ? secondsLeft(ttlMs, 1) : 0;
  }

  async reset(name: string, id: string): Promise<void> {
    await this.redis.del(this.key(name, id));
  }

  private key(name: string, id: string): string {
    return `${this.prefix}:${name}:${id}`;
  }
}

/** PTTL is -1/-2 when the key has no expiry or is gone: use the fallback. */
function secondsLeft(ttlMs: number, fallbackSeconds: number): number {
  return ttlMs > 0 ? Math.ceil(ttlMs / 1000) : fallbackSeconds;
}
