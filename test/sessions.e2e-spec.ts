import { Session } from '../src/auth/schemas/session.schema';
import { createTestApp, TestContext } from './utils/test-app';

const USER = {
  email: 'multi@test.com',
  password: 'User12345',
  name: 'Multi Device',
  phone: '+201222222222',
  gender: 'female',
};

/** bug 1.4: one session per device, logout, rotation + reuse detection. */
describe('Sessions (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    await t.http().post('/auth/register').send(USER).expect(201);
  });
  afterAll(() => t.close());

  const login = async (device: string) => {
    const res = await t
      .http()
      .post('/auth/login')
      .set('User-Agent', device)
      .send({ email: USER.email, password: USER.password })
      .expect(200);
    return res.body.data as { accessToken: string; refreshToken: string };
  };
  const refresh = (refreshToken: string) =>
    t.http().post('/auth/refresh').send({ refreshToken });
  const next = async (refreshToken: string) =>
    (await refresh(refreshToken).expect(201)).body.data.refreshToken as string;
  /** As if every token so far was exchanged more than 30 seconds ago. */
  const halfAMinuteLater = () =>
    t
      .getModel<Session>(Session.name)
      .updateMany(
        { revokedAt: { $ne: null } },
        { revokedAt: new Date(Date.now() - 31_000) },
      );

  it('two devices stay logged in at the same time', async () => {
    const phone = await login('phone');
    const dashboard = await login('dashboard');

    await refresh(phone.refreshToken).expect(201);
    await refresh(dashboard.refreshToken).expect(201);
  });

  it('refresh rotates: the new token works, the old one does not', async () => {
    const phone = await login('phone');
    const res = await refresh(phone.refreshToken).expect(201);
    const rotated = res.body.data.refreshToken as string;

    expect(rotated).not.toBe(phone.refreshToken);
    await refresh(rotated).expect(201);
  });

  it('reusing an old refresh token revokes the whole family (stolen token)', async () => {
    const phone = await login('phone');
    const stolen = phone.refreshToken;

    // The real user refreshes normally...
    const latest = await next(stolen);
    await halfAMinuteLater();
    // ...then the thief replays the old token: rejected...
    await refresh(stolen).expect(401);
    // ...and the family is revoked, so the latest token is dead too.
    await refresh(latest).expect(401);
  });

  describe('the answer got lost: a reload, or no signal for a moment', () => {
    it('the same token gets a new answer', async () => {
      const { refreshToken } = await login('phone');
      await next(refreshToken); // never arrived
      await next(refreshToken); // this one neither

      const arrived = await next(refreshToken);

      await refresh(arrived).expect(201);
    });

    it('the lost token does not stay open: used later, all of it ends', async () => {
      const { refreshToken } = await login('phone');
      const lost = await next(refreshToken);
      const arrived = await next(refreshToken);
      await halfAMinuteLater();

      await refresh(lost).expect(401);
      await refresh(arrived).expect(401);
    });

    it('its answer was used, so it did arrive: a stolen token, at any time', async () => {
      const { refreshToken } = await login('phone');
      const latest = await next(await next(refreshToken));

      await refresh(refreshToken).expect(401);
      await refresh(latest).expect(401);
    });

    it('after a logout nothing opens it again', async () => {
      const phone = await login('phone');
      const lost = await next(phone.refreshToken);
      await next(phone.refreshToken);
      await t
        .http()
        .post('/auth/logout')
        .set('Authorization', `Bearer ${phone.accessToken}`)
        .expect(200);

      await refresh(phone.refreshToken).expect(401);
      await refresh(lost).expect(401);
    });
  });

  it('logout revokes only the current device', async () => {
    const phone = await login('phone');
    const dashboard = await login('dashboard');

    await t
      .http()
      .post('/auth/logout')
      .set('Authorization', `Bearer ${phone.accessToken}`)
      .expect(200);

    await refresh(phone.refreshToken).expect(401);
    await refresh(dashboard.refreshToken).expect(201);
  });

  it('logout-all revokes every device', async () => {
    const phone = await login('phone');
    const dashboard = await login('dashboard');

    await t
      .http()
      .post('/auth/logout-all')
      .set('Authorization', `Bearer ${phone.accessToken}`)
      .expect(200);

    await refresh(phone.refreshToken).expect(401);
    await refresh(dashboard.refreshToken).expect(401);
  });

  it('lists active sessions without exposing token hashes', async () => {
    const phone = await login('phone');
    await login('dashboard');

    const res = await t
      .http()
      .get('/auth/sessions')
      .set('Authorization', `Bearer ${phone.accessToken}`)
      .expect(200);

    const sessions = res.body.data as Array<Record<string, unknown>>;
    // register + 2 logins
    expect(sessions).toHaveLength(3);
    expect(sessions.map((s) => s.userAgent)).toEqual(
      expect.arrayContaining(['phone', 'dashboard']),
    );
    expect(sessions.some((s) => s.current === true)).toBe(true);
    expect(JSON.stringify(sessions)).not.toContain('tokenHash');
  });

  it('parallel refresh with the same token: only ONE new token works (race)', async () => {
    const phone = await login('phone');
    await Promise.all(
      Array.from({ length: 5 }, () => refresh(phone.refreshToken).expect(201)),
    );
    const alive = await t
      .getModel<Session>(Session.name)
      .countDocuments({ userAgent: { $ne: 'phone' }, revokedAt: null });
    expect(alive).toBe(2); // this one, and the one from signing up
  });
});
