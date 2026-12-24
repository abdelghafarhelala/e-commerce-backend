import { createHash } from 'node:crypto';
import Redis from 'ioredis';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { REDIS_CLIENT } from '../src/jobs/queues';
import { drainQueues, fakeEmails } from './utils/jobs';
import { createTestApp, type TestContext } from './utils/test-app';
import { registerShopper } from './utils/users';

/** Phase 5, Step 8: a real feature that needs reliable email. */
describe('Password reset (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    await t.getModel('OneTimeToken').syncIndexes();
    fakeEmails(t.app).reset();
    const redis = t.app.get<Redis>(REDIS_CLIENT);
    const keys = await redis.keys(`${process.env.QUEUE_PREFIX}:rate:*`);
    if (keys.length) {
      await redis.del(...keys);
    }
  });

  const forgot = (email: string) =>
    t.http().post('/auth/forgot-password').send({ email });
  const reset = (token: string, newPassword = 'NewPass12345') =>
    t.http().post('/auth/reset-password').send({ token, newPassword });
  const login = (email: string, password: string) =>
    t.http().post('/auth/login').send({ email, password });

  /** Request a link and read the token from the email, like the user would. */
  async function requestLink(email: string) {
    await forgot(email).expect(200);
    await drainQueues(t.app);
    const mail = fakeEmails(t.app)
      .sent.filter((e) => e.to === email)
      .at(-1);
    const link = mail?.text.match(/http\S+\?token=(\S+)/);
    return { mail, token: link?.[1] ?? '' };
  }

  it('sends a single-use link; the database keeps only a hash of it', async () => {
    const s = await registerShopper(t);
    const { mail, token } = await requestLink(s.email);

    expect(mail?.subject).toBe('كلمة سر جديدة لحسابك');
    expect(mail?.text).toContain('http://localhost:3000/reset-password?token=');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes
    const [row] = await t
      .getModel<any>('OneTimeToken')
      .find({ purpose: 'password_reset' })
      .lean();
    expect(row.tokenHash).toBe(
      createHash('sha256').update(token).digest('hex'),
    );
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it('answers exactly the same for an unknown email (no account discovery)', async () => {
    const s = await registerShopper(t);
    const known = await forgot(s.email).expect(200);
    const unknown = await forgot('nobody@nowhere.test').expect(200);
    expect(unknown.body).toEqual(known.body);
    await drainQueues(t.app);
    expect(fakeEmails(t.app).sent.map((e) => e.to)).toEqual([s.email]);
  });

  it('resetting: new password works, old one and every old session do not, and the owner is told', async () => {
    const s = await registerShopper(t);
    const before = await login(s.email, 'User12345').expect(200);
    const { token } = await requestLink(s.email);

    await reset(token).expect(200);

    await login(s.email, 'User12345').expect(401);
    await login(s.email, 'NewPass12345').expect(200);
    await t
      .http()
      .post('/auth/refresh')
      .send({ refreshToken: before.body.data.refreshToken })
      .expect(401); // logged out everywhere

    await t.app.get(OutboxRelayService).relayPending();
    await drainQueues(t.app);
    expect(fakeEmails(t.app).sent.at(-1)).toMatchObject({
      to: s.email,
      subject: 'كلمة السر بتاعتك اتغيّرت',
    });
  });

  it('a link works once', async () => {
    const s = await registerShopper(t);
    const { token } = await requestLink(s.email);
    await reset(token).expect(200);
    const again = await reset(token, 'Another12345').expect(400);
    expect(again.body.code).toBe('RESET_TOKEN_INVALID');
  });

  it('an expired link is refused', async () => {
    const s = await registerShopper(t);
    const { token } = await requestLink(s.email);
    await t
      .getModel('OneTimeToken')
      .updateMany({}, { expiresAt: new Date(Date.now() - 1000) });
    expect((await reset(token).expect(400)).body.code).toBe(
      'RESET_TOKEN_INVALID',
    );
  });

  it('asking again cancels the older link', async () => {
    const s = await registerShopper(t);
    const first = await requestLink(s.email);
    const second = await requestLink(s.email);
    await reset(first.token).expect(400);
    await reset(second.token).expect(200);
  });

  it('a garbage token and a weak password are rejected', async () => {
    await reset('not-a-real-token').expect(400);
    const s = await registerShopper(t);
    const { token } = await requestLink(s.email);
    await reset(token, 'short').expect(400);
  });

  it('rate limits: 3 emails per address per hour (silently), 10 requests per IP (429)', async () => {
    const s = await registerShopper(t);
    for (let i = 0; i < 5; i++) {
      await forgot(s.email).expect(200);
    }
    await drainQueues(t.app);
    expect(fakeEmails(t.app).sent).toHaveLength(3);

    for (let i = 0; i < 5; i++) {
      await forgot(`other${i}@shop.test`).expect(200);
    }
    const limited = await forgot('one-more@shop.test').expect(429);
    expect(limited.body.code).toBe('TOO_MANY_REQUESTS');
  });
});
