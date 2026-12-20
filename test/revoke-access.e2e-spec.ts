import { JwtService } from '@nestjs/jwt';
import { drainQueues, fakeEmails } from './utils/jobs';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

/**
 * Phase 8, Step 4 (decision 4 = A + C): 15-minute access tokens, plus a
 * per-user "tokens issued before this moment are no longer valid" date in
 * Redis, set on role change, delete, password change and logout-all.
 */
describe('Taking access back (e2e)', () => {
  let t: TestContext;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    fakeEmails(t.app).reset();
    admin = await t.loginAsAdmin();
  });

  const login = (email: string, password = 'User12345') =>
    t.http().post('/auth/login').send({ email, password }).expect(200);

  /** A second admin, logged in: { token, refreshToken, userId }. */
  async function secondAdmin() {
    const user = await t.getModel<any>('User').create({
      email: 'admin2@test.com',
      password: 'Admin2-password',
      name: 'Second Admin',
      phone: '+201000000002',
      gender: 'male',
      role: 'admin',
      emailVerifiedAt: new Date(),
    });
    const res = await login('admin2@test.com', 'Admin2-password');
    return {
      token: res.body.data.accessToken as string,
      refreshToken: res.body.data.refreshToken as string,
      userId: String(user._id),
    };
  }

  it('access tokens live 15 minutes', async () => {
    const s = await registerShopper(t);
    const payload = t.app
      .get(JwtService)
      .decode<{ iat: number; exp: number }>(s.token);
    expect(payload.exp - payload.iat).toBe(15 * 60);
  });

  describe('a demoted admin', () => {
    it('loses admin powers on the NEXT request, with the token they already have', async () => {
      const a2 = await secondAdmin();
      await t.http().get('/users').set(bearer(a2.token)).expect(200);

      await t
        .http()
        .patch(`/users/${a2.userId}`)
        .set(bearer(admin))
        .send({ role: 'user' })
        .expect(200);

      await t.http().get('/users').set(bearer(a2.token)).expect(401);
    });

    it('refreshing gives a normal user token: shop yes, admin no', async () => {
      const a2 = await secondAdmin();
      await t
        .http()
        .patch(`/users/${a2.userId}`)
        .set(bearer(admin))
        .send({ role: 'user' })
        .expect(200);

      const refreshed = await t
        .http()
        .post('/auth/refresh')
        .send({ refreshToken: a2.refreshToken })
        .expect(201);
      const token = refreshed.body.data.accessToken as string;
      await t.http().get('/cart').set(bearer(token)).expect(200);
      await t.http().get('/users').set(bearer(token)).expect(403);
    });
  });

  it('a deleted user: 401 at once', async () => {
    const s = await registerShopper(t);
    await t.http().get('/cart').set(bearer(s.token)).expect(200);
    await t.http().delete(`/users/${s.userId}`).set(bearer(admin)).expect(200);
    await t.http().get('/cart').set(bearer(s.token)).expect(401);
  });

  it('logout-all: the access tokens of the OTHER devices stop working too', async () => {
    const s = await registerShopper(t);
    const phone = (await login(s.email)).body.data.accessToken as string;
    const laptop = (await login(s.email)).body.data.accessToken as string;
    await t.http().get('/auth/sessions').set(bearer(phone)).expect(200);

    await t.http().post('/auth/logout-all').set(bearer(laptop)).expect(200);

    await t.http().get('/auth/sessions').set(bearer(phone)).expect(401);
    await t.http().get('/auth/sessions').set(bearer(laptop)).expect(401);
    // Logging in again right away (same second) works.
    const again = (await login(s.email)).body.data.accessToken as string;
    await t.http().get('/auth/sessions').set(bearer(again)).expect(200);
  });

  it('a password reset: old access tokens stop working, a new login works at once', async () => {
    const s = await registerShopper(t);
    await t.http().post('/auth/forgot-password').send({ email: s.email });
    await drainQueues(t.app);
    const mail = fakeEmails(t.app).sent.find((e) => e.to === s.email);
    const token = mail?.text.match(/\?token=(\S+)/)?.[1] ?? '';
    await t
      .http()
      .post('/auth/reset-password')
      .send({ token, newPassword: 'blue horse battery' })
      .expect(200);

    await t.http().get('/cart').set(bearer(s.token)).expect(401);
    const fresh = await login(s.email, 'blue horse battery');
    await t
      .http()
      .get('/cart')
      .set(bearer(fresh.body.data.accessToken as string))
      .expect(200);
  });

  it('an admin setting a new password: old access AND refresh tokens stop working', async () => {
    const s = await registerShopper(t);
    const device = await login(s.email);
    await t
      .http()
      .patch(`/users/${s.userId}`)
      .set(bearer(admin))
      .send({ password: 'blue horse battery' })
      .expect(200);

    await t
      .http()
      .get('/cart')
      .set(bearer(device.body.data.accessToken as string))
      .expect(401);
    await t
      .http()
      .post('/auth/refresh')
      .send({ refreshToken: device.body.data.refreshToken })
      .expect(401);
  });

  describe('nothing changes for everybody else', () => {
    it("another user's token keeps working", async () => {
      const a = await registerShopper(t);
      const b = await registerShopper(t);
      await t
        .http()
        .delete(`/users/${a.userId}`)
        .set(bearer(admin))
        .expect(200);
      await t.http().get('/cart').set(bearer(b.token)).expect(200);
    });

    it('changing only the name takes nothing away', async () => {
      const s = await registerShopper(t);
      await t
        .http()
        .patch(`/users/${s.userId}`)
        .set(bearer(admin))
        .send({ name: 'New Name' })
        .expect(200);
      await t.http().get('/cart').set(bearer(s.token)).expect(200);
    });

    it('promoting a user to admin also takes effect at once (old token: 401, refresh: admin)', async () => {
      const s = await registerShopper(t);
      const device = await login(s.email);
      await t
        .http()
        .patch(`/users/${s.userId}`)
        .set(bearer(admin))
        .send({ role: 'admin' })
        .expect(200);
      await t
        .http()
        .get('/cart')
        .set(bearer(device.body.data.accessToken as string))
        .expect(401);
      const refreshed = await t
        .http()
        .post('/auth/refresh')
        .send({ refreshToken: device.body.data.refreshToken })
        .expect(201);
      await t
        .http()
        .get('/users')
        .set(bearer(refreshed.body.data.accessToken as string))
        .expect(200);
    });
  });
});
