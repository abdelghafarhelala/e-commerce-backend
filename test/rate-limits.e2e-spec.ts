import Redis from 'ioredis';
import { AuthService } from '../src/auth/auth.service';
import { REDIS_CLIENT } from '../src/jobs/queues';
import { createTestApp, type TestContext } from './utils/test-app';
import { registerShopper, shopperSignUp } from './utils/users';

const PASSWORD = 'User12345';

/** Phase 8, Step 1: limits shared by every server (Redis), 429 + Retry-After. */
describe('Rate limits (e2e)', () => {
  let t: TestContext;
  let redis: Redis;

  beforeAll(async () => {
    t = await createTestApp();
    redis = t.app.get<Redis>(REDIS_CLIENT);
  });
  afterAll(() => t.close());
  beforeEach(() => t.resetDb()); // also empties every rate counter

  /** Sign-up through HTTP (registerShopper() skips the route and its limit). */
  const signUp = (ctx = t) =>
    ctx.http().post('/auth/register').send(shopperSignUp());

  const login = (email: string, password: string, ctx = t) =>
    ctx.http().post('/auth/login').send({ email, password });

  /** Every "over the limit" answer looks the same. */
  const expectLimited = (res: {
    status: number;
    headers: Record<string, string>;
    body: { code?: string; data?: { retryAfter?: number } };
  }) => {
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('TOO_MANY_REQUESTS');
    const retryAfter = Number(res.headers['retry-after']);
    expect(retryAfter).toBeGreaterThan(0);
    expect(res.body.data?.retryAfter).toBe(retryAfter);
    return retryAfter;
  };

  describe('login: 5 failures per IP + email in 15 minutes', () => {
    it('the 6th try after 5 wrong passwords gets 429 + Retry-After, even with the right password', async () => {
      const { email } = await registerShopper(t);
      for (let i = 0; i < 5; i++) {
        await login(email, 'wrong-password').expect(401);
      }
      const retryAfter = expectLimited(await login(email, PASSWORD));
      expect(retryAfter).toBeLessThanOrEqual(15 * 60);
    });

    it('another account from the same IP still logs in', async () => {
      const victim = await registerShopper(t);
      const other = await registerShopper(t);
      for (let i = 0; i < 5; i++) {
        await login(victim.email, 'wrong-password').expect(401);
      }
      await login(other.email, PASSWORD).expect(200);
    });

    it('unknown emails are counted the same way (no hint that they are unknown)', async () => {
      for (let i = 0; i < 5; i++) {
        await login('nobody@test.com', 'wrong-password').expect(401);
      }
      expectLimited(await login('nobody@test.com', 'wrong-password'));
    });

    it('the email is compared without case or spaces', async () => {
      const { email } = await registerShopper(t);
      for (let i = 0; i < 5; i++) {
        await login(i % 2 ? email.toUpperCase() : email, 'x-wrong').expect(401);
      }
      expectLimited(await login(email.toUpperCase(), PASSWORD));
    });

    it('a correct login clears the failures of that IP + email', async () => {
      const { email } = await registerShopper(t);
      for (let i = 0; i < 4; i++) {
        await login(email, 'wrong-password').expect(401);
      }
      await login(email, PASSWORD).expect(200);
      for (let i = 0; i < 4; i++) {
        await login(email, 'wrong-password').expect(401);
      }
      await login(email, PASSWORD).expect(200);
    });

    it('works again once the window is over', async () => {
      const { email } = await registerShopper(t);
      for (let i = 0; i < 5; i++) {
        await login(email, 'wrong-password').expect(401);
      }
      expectLimited(await login(email, PASSWORD));
      // "Move the clock": end every window now instead of waiting 15
      // minutes. A window that is over is a counter that is gone, so delete
      // them (no need to wait even 20 ms for them to expire).
      const keys = await redis.keys(`${process.env.QUEUE_PREFIX}:rate:*`);
      await redis.del(...keys);
      await login(email, PASSWORD).expect(200);
    });
  });

  describe('login: 20 failures per email in an hour (an attack from many IPs)', () => {
    it('blocks the 21st try on that email, whatever the IP', async () => {
      const { email } = await registerShopper(t);
      const auth = t.app.get(AuthService);
      // Each try from a different IP: the IP + email limit never triggers.
      for (let i = 0; i < 20; i++) {
        await expect(
          auth.login({ email, password: 'wrong' }, { ip: `198.51.100.${i}` }),
        ).rejects.toMatchObject({ status: 401 });
      }
      await expect(
        auth.login({ email, password: PASSWORD }, { ip: '203.0.113.99' }),
      ).rejects.toMatchObject({ status: 429 });
    });

    it('correct logins do not count', async () => {
      const { email } = await registerShopper(t);
      const auth = t.app.get(AuthService);
      for (let i = 0; i < 25; i++) {
        await auth.login(
          { email, password: PASSWORD },
          { ip: `198.51.100.${i}` },
        );
      }
      await expect(
        auth.login({ email, password: 'wrong' }, { ip: '203.0.113.99' }),
      ).rejects.toMatchObject({ status: 401 });
    });
  });

  describe('per IP, per route', () => {
    it('login: 50 tries per IP in 15 minutes, right or wrong', async () => {
      for (let i = 0; i < 50; i++) {
        // 50 different emails: only the per-IP limit can stop this.
        await login(`user${i}@test.com`, 'wrong-password').expect(401);
      }
      expectLimited(await login('user-last@test.com', 'wrong-password'));
    });

    it('register: 10 per IP in an hour', async () => {
      for (let i = 0; i < 10; i++) {
        await signUp().expect(201);
      }
      expectLimited(await signUp());
    });

    it('refresh: 60 per IP per minute', async () => {
      for (let i = 0; i < 60; i++) {
        await t
          .http()
          .post('/auth/refresh')
          .send({ refreshToken: `not-a-real-token-${i}` })
          .expect(401);
      }
      expectLimited(
        await t.http().post('/auth/refresh').send({ refreshToken: 'again' }),
      );
    });

    it('everything else: 300 per IP per minute', async () => {
      for (let i = 0; i < 300; i++) {
        await t.http().get('/store/categories/tree').expect(200);
      }
      expectLimited(await t.http().get('/store/categories/tree'));
    });

    it('payment webhooks are never limited (the provider sends bursts from a few IPs)', async () => {
      for (let i = 0; i < 310; i++) {
        const res = await t
          .http()
          .post('/payments/webhooks/fake')
          .set('Content-Type', 'application/json')
          .send('{}');
        expect(res.status).not.toBe(429);
      }
    });
  });

  describe('older limits use the same answer', () => {
    it('forgot-password over its limit also sends Retry-After', async () => {
      for (let i = 0; i < 10; i++) {
        await t
          .http()
          .post('/auth/forgot-password')
          .send({ email: `a${i}@test.com` })
          .expect(200);
      }
      expectLimited(
        await t
          .http()
          .post('/auth/forgot-password')
          .send({ email: 'b@test.com' }),
      );
    });
  });

  describe('two API servers share one counter (Redis)', () => {
    let second: TestContext;
    beforeAll(async () => {
      second = await createTestApp({ role: 'api' });
    });
    afterAll(() => second.close());

    it('3 failures on one server + 2 on the other = blocked on both', async () => {
      const { email } = await registerShopper(t);
      for (let i = 0; i < 3; i++) {
        await login(email, 'wrong-password', t).expect(401);
      }
      for (let i = 0; i < 2; i++) {
        await login(email, 'wrong-password', second).expect(401);
      }
      expectLimited(await login(email, PASSWORD, second));
      expectLimited(await login(email, PASSWORD, t));
    });

    it('route limits too: 6 sign-ups on one server + 4 on the other = the 11th is refused', async () => {
      for (let i = 0; i < 6; i++) {
        await signUp(t).expect(201);
      }
      for (let i = 0; i < 4; i++) {
        await signUp(second).expect(201);
      }
      expectLimited(await signUp(second));
    });
  });
});
