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
    const next = (await refresh(stolen).expect(201)).body.data.refreshToken;
    // ...then the thief replays the old token: rejected...
    await refresh(stolen).expect(401);
    // ...and the family is revoked, so the latest token is dead too.
    await refresh(next).expect(401);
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

  it('parallel refresh with the same token: only ONE succeeds (race)', async () => {
    const phone = await login('phone');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => refresh(phone.refreshToken)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  });
});
