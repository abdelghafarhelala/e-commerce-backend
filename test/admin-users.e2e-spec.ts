import { Types } from 'mongoose';
import { AdminAlertsService } from '../src/emails/admin-alerts.service';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

/** The dashboard's list of users, and what an admin can't do to themselves. */
describe('Admin users (e2e)', () => {
  let t: TestContext;
  let admin: Record<string, string>;
  let adminId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    admin = bearer(await t.loginAsAdmin());
    const me = await t.http().get('/users/me').set(admin).expect(200);
    adminId = me.body.data.id;
    await t
      .getModel('User')
      .updateOne({ _id: adminId }, { emailVerifiedAt: new Date() });
  });

  const get = (path = '', status = 200) =>
    t.http().get(`/admin/users${path}`).set(admin).expect(status);
  const names = async (query: string) =>
    ((await get(query)).body.data as { name: string }[]).map((u) => u.name);

  async function user(name: string, more: Record<string, unknown> = {}) {
    const saved = await t.getModel('User').create({
      name,
      email: `${new Types.ObjectId().toString()}@test.com`,
      phone: '+201000000009',
      gender: 'female',
      password: 'blue horse battery',
      emailVerifiedAt: new Date(),
      ...more,
    });
    return String(saved._id);
  }
  const order = (userId: string, total: number, status: string, i: number) =>
    t.getModel('Order').create({
      orderNumber: `ORD-2026-00000${i}`,
      user: userId,
      items: [],
      subtotal: total,
      shippingFee: 0,
      total,
      paymentMethod: 'cod',
      status,
      idempotencyKey: `key-${i}`,
      requestHash: 'x',
      shippingAddress: {
        fullName: 'Sara',
        phone: '01099999999',
        governorate: 'cairo',
        city: 'City',
        street: 'Street',
      },
    });

  it('each with what they ordered, and never a password', async () => {
    const id = await user('Mona Ali', { email: 'mona@test.com' });
    await order(id, 10000, 'delivered', 1);
    await order(id, 5000, 'pending', 2);
    await order(id, 90000, 'cancelled', 3);

    const list = await get('?search=mona');
    expect(list.body).toMatchObject({ page: 1, totalPages: 1 });
    const mona = {
      id,
      name: 'Mona Ali',
      email: 'mona@test.com',
      phone: '+201000000009',
      gender: 'female',
      role: 'user',
      emailVerified: true,
      blocked: false,
      createdAt: expect.any(String) as string,
      // Cancelled ones are not bought: as in the sales report.
      orders: 2,
      spent: 15000,
    };
    expect(list.body.data).toEqual([mona]);
    expect((await get(`/${id}`)).body.data).toEqual(mona);
    await get(`/${String(new Types.ObjectId())}`, 404);
    await get('/nonsense', 404);
  });

  it('searches by name, email and phone', async () => {
    await user('أحمد علي', { email: 'ahmed@test.com', phone: '01012345678' });
    await user('Sara Ali', { email: 'sara@test.com', phone: '+201155555555' });
    expect(await names('?search=احمد')).toEqual(['أحمد علي']);
    expect(await names('?search=ali sa')).toEqual(['Sara Ali']);
    expect(await names('?search=SARA@')).toEqual(['Sara Ali']);
    expect(await names('?search=%2B20101234')).toEqual(['أحمد علي']);
    expect(await names('?search=01155555')).toEqual(['Sara Ali']);
    expect(await names('?search=.*')).toEqual([]);
  });

  it('filters, sorts, pages and counts; deleted ones are gone', async () => {
    const at = (day: number) => new Date(Date.UTC(2020, 0, day));
    await user('A', { createdAt: at(1) });
    await user('B', { createdAt: at(2), emailVerifiedAt: null });
    await user('C', { createdAt: at(3), role: 'admin' });
    await user('D', { createdAt: at(4), deletedAt: new Date() });

    expect((await names('')).slice(1)).toEqual(['C', 'B', 'A']);
    expect((await names('?sort=oldest')).slice(0, 3)).toEqual(['A', 'B', 'C']);
    expect(await names('?role=user')).toEqual(['B', 'A']);
    expect(await names('?verified=false')).toEqual(['B']);
    expect(await names('?role=user&verified=true')).toEqual(['A']);
    expect((await get('?page=2&limit=3')).body).toMatchObject({
      page: 2,
      totalPages: 2,
    });
    expect((await get('/role-counts')).body.data).toEqual({
      total: 4,
      user: 2,
      admin: 2,
      blocked: 0,
    });
    expect(
      (await get('/role-counts?verified=false&role=admin')).body.data,
    ).toEqual({ total: 1, user: 1, admin: 0, blocked: 0 });
    await get('?role=boss', 400);
    await get('?verified=maybe', 400);
  });

  it('totals', async () => {
    const old = await user('Old', { createdAt: new Date('2020-01-01') });
    await user('Unproven', { emailVerifiedAt: null });
    const gone = await user('Gone', { deletedAt: new Date() });
    await order(old, 1000, 'delivered', 1);
    await order(old, 1000, 'delivered', 2);
    await order(gone, 1000, 'delivered', 3);
    expect((await get('/totals')).body.data).toEqual({
      total: 3,
      newUsers: 2, // the admin and "Unproven": the last 30 days
      buyers: 1,
      unverified: 1,
    });
  });

  it('an admin can’t take away their own role, or delete themselves here', async () => {
    const own = `/users/${adminId}`;
    const role = await t
      .http()
      .patch(own)
      .set(admin)
      .send({ role: 'user' })
      .expect(409);
    expect(role.body.code).toBe('OWN_ACCOUNT');
    const gone = await t.http().delete(own).set(admin).expect(409);
    expect(gone.body.code).toBe('OWN_ACCOUNT');
    // Everything else about themselves is fine, and so are other people.
    await t.http().patch(own).set(admin).send({ name: 'Me' }).expect(200);
    await t.http().patch(own).set(admin).send({ role: 'admin' }).expect(200);
    const s = await registerShopper(t);
    await t
      .http()
      .patch(`/users/${s.userId}`)
      .set(admin)
      .send({ role: 'admin' })
      .expect(200);
    await t.http().delete(`/users/${s.userId}`).set(admin).expect(200);
  });

  describe('blocking', () => {
    const post = (id: string, action: 'block' | 'unblock', status = 200) =>
      t.http().post(`/admin/users/${id}/${action}`).set(admin).expect(status);
    const login = (email: string, status: number, password = 'User12345') =>
      t.http().post('/auth/login').send({ email, password }).expect(status);

    it('ends every login at once, and lets nobody back in', async () => {
      const s = await registerShopper(t);
      const { body } = await login(s.email, 200);
      const { refreshToken } = body.data as { refreshToken: string };
      await t.http().get('/users/me').set(bearer(s.token)).expect(200);

      const blocked = await post(s.userId, 'block');
      expect(blocked.body.data).toMatchObject({ id: s.userId, blocked: true });

      await t.http().get('/users/me').set(bearer(s.token)).expect(401);
      await t.http().post('/auth/refresh').send({ refreshToken }).expect(401);
      const refused = await login(s.email, 403);
      expect(refused.body.code).toBe('ACCOUNT_BLOCKED');
      // Without the right password it says nothing about the account.
      const wrong = await login(s.email, 401, 'Not-the-password');
      expect(wrong.body.code).not.toBe('ACCOUNT_BLOCKED');
    });

    it('a login that slipped through while blocking ends at its refresh', async () => {
      const s = await registerShopper(t);
      const { body } = await login(s.email, 200);
      await t
        .getModel('User')
        .updateOne({ _id: s.userId }, { blockedAt: new Date() });
      await t
        .http()
        .post('/auth/refresh')
        .send({ refreshToken: body.data.refreshToken })
        .expect(401);
    });

    it('unblocking lets them log in again, with everything they had', async () => {
      const s = await registerShopper(t);
      await order(s.userId, 1000, 'delivered', 1);
      await post(s.userId, 'block');
      const back = await post(s.userId, 'unblock');
      expect(back.body.data).toMatchObject({ blocked: false, orders: 1 });
      await login(s.email, 200);
    });

    it('twice is once; the log says who and when', async () => {
      const id = await user('Mona');
      await post(id, 'block');
      await post(id, 'block');
      await post(id, 'unblock');
      await post(id, 'unblock');
      const log = await t
        .http()
        .get(`/admin/audit?targetId=${id}`)
        .set(admin)
        .expect(200);
      expect(
        (log.body.data as { action: string; actor: { userId: string } }[]).map(
          ({ action, actor }) => [action, actor.userId],
        ),
      ).toEqual([
        ['user.unblock', adminId],
        ['user.block', adminId],
      ]);
    });

    it('is a filter, with its own number', async () => {
      await user('Free');
      await post(await user('Mona'), 'block');
      expect(await names('?blocked=true')).toEqual(['Mona']);
      expect(await names('?blocked=false&role=user')).toEqual(['Free']);
      expect((await get('/role-counts?blocked=true')).body.data).toEqual({
        total: 3,
        user: 2,
        admin: 1,
        blocked: 1,
      });
    });

    it('never yourself, a deleted account or a nonsense id', async () => {
      const own = await post(adminId, 'block', 409);
      expect(own.body.code).toBe('OWN_ACCOUNT');
      await post(await user('Gone', { deletedAt: new Date() }), 'block', 404);
      await post('nonsense', 'block', 404);
    });

    it('a blocked admin gets no admin emails', async () => {
      await user('Old boss', {
        role: 'admin',
        email: 'boss@test.com',
        blockedAt: new Date(),
      });
      const to = await t.app.get(AdminAlertsService).recipients();
      expect(to).toHaveLength(1);
      expect(to).not.toContain('boss@test.com');
    });
  });
});
