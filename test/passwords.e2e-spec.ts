import { drainQueues, fakeEmails } from './utils/jobs';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper, shopperSignUp } from './utils/users';

/** Phase 8, Step 2: the rules apply on register, reset, and admin-made users. */
describe('Password rules (e2e)', () => {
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

  const expectWeak = (
    res: { status: number; body: { code?: string; data?: unknown } },
    reason: string,
  ) => {
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('WEAK_PASSWORD');
    expect(res.body.data).toEqual({ reason });
  };

  describe('register', () => {
    it.each([
      ['short1', 'TOO_SHORT'],
      ['x'.repeat(73), 'TOO_LONG'],
      ['password123', 'COMMON_PASSWORD'],
    ])('refuses %j (%s)', async (password, reason) => {
      const res = await t
        .http()
        .post('/auth/register')
        .send({ ...shopperSignUp(), password });
      expectWeak(res, reason);
    });

    it('refuses the email itself as the password', async () => {
      const body = shopperSignUp();
      const res = await t
        .http()
        .post('/auth/register')
        .send({ ...body, password: body.email.toUpperCase() });
      expectWeak(res, 'SAME_AS_PERSONAL_INFO');
    });

    it('creates no user when the password is refused', async () => {
      const body = shopperSignUp();
      await t
        .http()
        .post('/auth/register')
        .send({ ...body, password: 'qwerty123' });
      expect(await t.getModel('User').exists({ email: body.email })).toBeNull();
    });

    it('accepts a good password, and a used email still answers 409 (decision 3)', async () => {
      const body = { ...shopperSignUp(), password: 'blue horse battery' };
      await t.http().post('/auth/register').send(body).expect(201);
      await t.http().post('/auth/register').send(body).expect(409);
    });
  });

  describe('admin-made users', () => {
    it('POST /users refuses a weak password', async () => {
      const res = await t
        .http()
        .post('/users')
        .set(bearer(admin))
        .send({ ...shopperSignUp(), password: '12345678' });
      expectWeak(res, 'COMMON_PASSWORD');
    });

    it('PATCH /users/:id refuses a weak password, compared with the CURRENT name', async () => {
      const s = await registerShopper(t); // name "Test Shopper"
      const res = await t
        .http()
        .patch(`/users/${s.userId}`)
        .set(bearer(admin))
        .send({ password: 'test shopper' });
      expectWeak(res, 'SAME_AS_PERSONAL_INFO');
      // The old password still works: nothing was changed.
      await t
        .http()
        .post('/auth/login')
        .send({ email: s.email, password: 'User12345' })
        .expect(200);
    });

    it('PATCH /users/:id without a password is not checked', async () => {
      const s = await registerShopper(t);
      await t
        .http()
        .patch(`/users/${s.userId}`)
        .set(bearer(admin))
        .send({ name: 'New Name' })
        .expect(200);
    });
  });

  describe('reset', () => {
    async function resetToken(email: string) {
      await t.http().post('/auth/forgot-password').send({ email }).expect(200);
      await drainQueues(t.app);
      const mail = fakeEmails(t.app).sent.find((e) => e.to === email);
      return mail?.text.match(/\?token=(\S+)/)?.[1] ?? '';
    }

    it('refuses a weak new password, and the link still works afterwards', async () => {
      const s = await registerShopper(t);
      const token = await resetToken(s.email);
      const weak = await t
        .http()
        .post('/auth/reset-password')
        .send({ token, newPassword: 'iloveyou' });
      expectWeak(weak, 'COMMON_PASSWORD');
      // Not used up by the refused try: the user just picks a better one.
      await t
        .http()
        .post('/auth/reset-password')
        .send({ token, newPassword: 'blue horse battery' })
        .expect(200);
    });
  });

  it('existing users with an old short password can still log in', async () => {
    // Made before the rules (directly in the database, like old accounts).
    await t.getModel('User').create({
      email: 'old@test.com',
      password: 'abcd',
      name: 'Old User',
      phone: '+201000000009',
      gender: 'male',
    });
    await t
      .http()
      .post('/auth/login')
      .send({ email: 'old@test.com', password: 'abcd' })
      .expect(200);
  });
});
