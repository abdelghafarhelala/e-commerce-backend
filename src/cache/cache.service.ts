import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { ClientSession } from 'mongoose';
import { CACHE_REDIS } from './cache.constants';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** "Redis didn't answer" (different from "no note": null). */
const DOWN = Symbol('REDIS_DOWN');

/**
 * "Cache-aside" in Redis (Phase 6, Step 8). Like a note on your desk: the
 * first time, look the answer up (MongoDB) and write the note; next time,
 * read the note.
 *
 * Rules (docs/phase-6-performance.md, Step 8):
 * - Only answers that are the SAME FOR EVERYONE (never a cart, an order...).
 * - Every note expires (TTL, with a little randomness so notes don't all
 *   expire in the same second).
 * - On a change: save in MongoDB FIRST, THEN delete the note (never
 *   rewrite it). Inside a transaction: delete after the commit.
 * - One rebuild at a time: the first reader takes a short lock; the others
 *   wait a moment for its note instead of all asking MongoDB.
 * - Redis down must not mean app down: on any Redis error we log and ask
 *   MongoDB directly.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);
  private readonly prefix: string;
  private lastWarnAt = 0;

  constructor(
    @Inject(CACHE_REDIS) private readonly redis: Redis,
    config: ConfigService,
  ) {
    this.prefix = `${config.getOrThrow<string>('QUEUE_PREFIX')}:cache:`;
  }

  /**
   * The note for `key`, or build it with `load`, save it for about
   * `ttlSeconds`, and return it. `load` must return JSON-safe data.
   */
  async getOrBuild<T>(
    key: string,
    ttlSeconds: number,
    load: () => Promise<T>,
  ): Promise<T> {
    const full = this.prefix + key;
    // Only REDIS errors mean "skip the cache". Errors from load() (a 404,
    // say) are the answer, and go to the caller unchanged.
    const hit = await this.safe(() => this.redis.get(full));
    if (hit === DOWN) return load();
    if (hit !== null) return JSON.parse(hit) as T;

    // Nobody has the note. Try to be THE one who rebuilds it.
    const lock = `${full}:lock`;
    const gotLock = await this.safe(() =>
      this.redis.set(lock, '1', 'PX', 5_000, 'NX'),
    );
    if (gotLock === DOWN) return load();
    if (gotLock) {
      try {
        const value = await load();
        await this.safe(() =>
          this.redis.set(
            full,
            JSON.stringify(value),
            'EX',
            this.jitter(ttlSeconds),
          ),
        );
        return value;
      } finally {
        await this.safe(() => this.redis.del(lock));
      }
    }

    // Someone else is rebuilding: wait a little for their note.
    for (let i = 0; i < 40; i++) {
      await sleep(25);
      const ready = await this.safe(() => this.redis.get(full));
      if (ready === DOWN) break;
      if (ready !== null) return JSON.parse(ready) as T;
    }
    // Waited 1 s (or Redis died): don't keep the shopper waiting.
    return load();
  }

  /** Runs a Redis command; on any Redis error, logs and returns DOWN. */
  private async safe<R>(command: () => Promise<R>): Promise<R | typeof DOWN> {
    try {
      return await command();
    } catch (error) {
      this.warn(`cache unavailable, using MongoDB: ${String(error)}`);
      return DOWN;
    }
  }

  /** At most one warning per 10 s: Redis down must not flood the logs. */
  private warn(message: string): void {
    const now = Date.now();
    if (now - this.lastWarnAt > 10_000) {
      this.lastWarnAt = now;
      this.logger.warn(message);
    }
  }

  /**
   * Deletes notes. With a session: AFTER the transaction ends, so nobody can
   * rebuild a note from the old data between our delete and our commit.
   * (After an abort the delete is useless but harmless: deleting is always
   * safe.)
   */
  async invalidate(
    keys: string[],
    session: ClientSession | null = null,
  ): Promise<void> {
    if (!keys.length) return;
    if (session?.inTransaction()) {
      session.once('ended', () => void this.deleteNow(keys));
      return;
    }
    await this.deleteNow(keys);
  }

  /** Deletes every note whose key starts with `keyPrefix` (rare admin changes). */
  async invalidatePrefix(keyPrefix: string): Promise<void> {
    try {
      let cursor = '0';
      do {
        const [next, found] = await this.redis.scan(
          cursor,
          'MATCH',
          `${this.prefix}${keyPrefix}*`,
          'COUNT',
          500,
        );
        cursor = next;
        if (found.length) await this.redis.del(...found);
      } while (cursor !== '0');
    } catch (error) {
      this.warn(`cache prefix delete failed: ${String(error)}`);
    }
  }

  private async deleteNow(keys: string[]): Promise<void> {
    try {
      await this.redis.del(...keys.map((k) => this.prefix + k));
    } catch (error) {
      // The TTL cleans it up at the latest: wrong for minutes, never forever.
      this.warn(`cache delete failed: ${String(error)}`);
    }
  }

  /** ttl +/- 10%: notes made together don't all expire in the same second. */
  private jitter(ttlSeconds: number): number {
    return Math.round(ttlSeconds * (0.9 + Math.random() * 0.2));
  }
}
