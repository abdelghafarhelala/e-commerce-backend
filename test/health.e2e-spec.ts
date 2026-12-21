import type Redis from 'ioredis';
import { HEALTH_TIMEOUT_MS } from '../src/health/health.controller';
import { ShutdownState } from '../src/health/shutdown-state';
import { REDIS_CLIENT } from '../src/jobs/queues';
import { createTestApp, type TestContext } from './utils/test-app';

/**
 * Phase 11, Step 1: what the server platform asks every few seconds.
 * live = "restart me?", ready = "send me shoppers?".
 */
describe('Health checks (e2e)', () => {
  let t: TestContext;
  let redis: Redis;

  beforeAll(async () => {
    t = await createTestApp();
    redis = t.app.get<Redis>(REDIS_CLIENT);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => t.close());

  /** A Redis that never answers (a network problem, not a refusal). */
  const redisHangs = () =>
    jest
      .spyOn(redis, 'ping')
      .mockReturnValue(new Promise<'PONG'>(() => undefined));

  it('live: 200, no login needed', async () => {
    const res = await t.http().get('/health/live').expect(200);
    expect(res.body.data).toEqual({ status: 'ok' });
  });

  it('ready: 200 when MongoDB and Redis answer', async () => {
    const res = await t.http().get('/health/ready').expect(200);
    expect(res.body.data).toMatchObject({
      status: 'ok',
      info: {
        app: { status: 'up' },
        mongodb: { status: 'up' },
        redis: { status: 'up' },
      },
    });
  });

  it('ready: 503 when Redis hangs, and quickly (not after 30 s)', async () => {
    redisHangs();
    const started = Date.now();
    const res = await t.http().get('/health/ready').expect(503);
    expect(Date.now() - started).toBeLessThan(HEALTH_TIMEOUT_MS + 1500);
    expect(res.body.data).toMatchObject({
      redis: { status: 'down', message: 'timeout' },
      mongodb: { status: 'up' },
    });
  });

  it('live stays 200 while Redis hangs: a database problem must not restart the app', async () => {
    redisHangs();
    await t.http().get('/health/live').expect(200);
  });

  it('tells nothing secret: no addresses, ports or versions', async () => {
    redisHangs();
    const res = await t.http().get('/health/ready').expect(503);
    const body = JSON.stringify(res.body);
    for (const secret of [
      'localhost',
      '27018',
      '6379',
      'mongodb://',
      'redis://',
      '_test',
    ]) {
      expect(body).not.toContain(secret);
    }
  });

  it('is not rate limited: the platform may ask as often as it likes', async () => {
    const before = await redis.keys(`${process.env.QUEUE_PREFIX}:rate:*`);
    for (let i = 0; i < 5; i++) {
      await t.http().get('/health/ready').expect(200);
      await t.http().get('/health/live').expect(200);
    }
    const after = await redis.keys(`${process.env.QUEUE_PREFIX}:rate:*`);
    expect(after.length).toBe(before.length);
  });

  // Last: the app stays "closing" after this.
  it('ready: 503 as soon as shutdown starts, while live stays 200', async () => {
    t.app.get(ShutdownState).beforeApplicationShutdown();
    const res = await t.http().get('/health/ready').expect(503);
    expect(res.body.data).toMatchObject({
      app: { status: 'down', message: 'shutting down' },
    });
    await t.http().get('/health/live').expect(200);
  });
});
