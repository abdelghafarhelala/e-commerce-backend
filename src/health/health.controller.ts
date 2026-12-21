import { Controller, Get, Inject, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
  MongooseHealthIndicator,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../jobs/queues';
import { ShutdownState } from './shutdown-state';

/** A check that takes longer than this counts as "down". */
export const HEALTH_TIMEOUT_MS = 1000;

/**
 * Phase 11, Step 1: two questions from the server platform.
 *
 * - /health/live: "is the process alive?" Checks NOTHING outside the app.
 *   If it fails, the platform restarts the app. A database outage must
 *   never cause that: restarting every copy wouldn't bring MongoDB back.
 * - /health/ready: "can it serve shoppers now?" MongoDB and Redis answer,
 *   and we are not shutting down. If not, the platform stops sending
 *   traffic to this copy (no restart).
 *
 * No login (the platform has no account), no rate limit, no cache, and
 * nothing secret in the answer. Files (MinIO) are not checked: without
 * them only uploads fail, shoppers can still browse and buy.
 */
@ApiTags('health')
@SkipThrottle()
// The platform has this address saved: it never gets a version.
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly mongo: MongooseHealthIndicator,
    private readonly indicators: HealthIndicatorService,
    private readonly shutdown: ShutdownState,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([
      () => this.notShuttingDown(),
      () => this.mongo.pingCheck('mongodb', { timeout: HEALTH_TIMEOUT_MS }),
      () => this.redisPing(),
    ]);
  }

  private notShuttingDown() {
    const session = this.indicators.check('app');
    return this.shutdown.isShuttingDown
      ? session.down('shutting down')
      : session.up();
  }

  private async redisPing() {
    const session = this.indicators.check('redis');
    let timer: NodeJS.Timeout | undefined;
    try {
      // ioredis waits (and queues commands) while Redis is unreachable:
      // without our own limit, this check could hang for ever.
      await Promise.race([
        this.redis.ping(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('timeout')),
            HEALTH_TIMEOUT_MS,
          );
        }),
      ]);
      return session.up();
    } catch (error) {
      return session.down(error instanceof Error ? error.message : 'down');
    } finally {
      clearTimeout(timer);
    }
  }
}
