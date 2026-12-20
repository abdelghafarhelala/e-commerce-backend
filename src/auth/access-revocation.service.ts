import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { MAX_ACCESS_TOKEN_SECONDS } from '../config/env.validation';
import { REDIS_CLIENT } from '../jobs/queues';

/**
 * "Every access token this user got BEFORE this moment is no longer valid"
 * (Phase 8, decision 4, option C). A signed token can't be changed or taken
 * back, so instead we remember, per user, the moment from which tokens count.
 *
 * One tiny Redis key per user, read on every logged-in request (~0.1 ms).
 * It only has to outlive the longest access token: older tokens are expired
 * anyway, so the key deletes itself after MAX_ACCESS_TOKEN_SECONDS.
 */
@Injectable()
export class AccessRevocationService {
  private readonly prefix: string;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService,
  ) {
    this.prefix = `${config.getOrThrow<string>('QUEUE_PREFIX')}:auth:valid-after`;
  }

  /** Role change, delete, password change, logout-all. */
  async revokeTokensIssuedBefore(userId: string, now = Date.now()) {
    await this.redis.set(
      this.key(userId),
      String(now),
      'EX',
      MAX_ACCESS_TOKEN_SECONDS,
    );
  }

  /** False when the token was issued before the user's "valid after" date. */
  async isStillValid(userId: string, issuedAtMs: number): Promise<boolean> {
    const validAfter = await this.redis.get(this.key(userId));
    return validAfter === null || issuedAtMs >= Number(validAfter);
  }

  private key(userId: string): string {
    return `${this.prefix}:${userId}`;
  }
}
