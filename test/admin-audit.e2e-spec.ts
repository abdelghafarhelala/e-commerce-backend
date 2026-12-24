import { Types } from 'mongoose';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

const DAY_MS = 86_400_000;

/** The dashboard's audit log screen: names instead of ids, search, counts. */
describe('Audit log for the dashboard (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let adminId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    const admin = await t.getModel<any>('User').findOne({ role: 'admin' });
    adminId = String(admin._id);
    await t.getModel('AuditLog').deleteMany({}); // the category of init()
  });

  const get = async (path: string) =>
    (await t.http().get(`/admin/audit${path}`).set(shop.admin()).expect(200))
      .body;
  const targets = async (query: string) =>
    ((await get(`?page=1&${query}`)).data as any[]).map((l) => l.target.name);

  /** A line as another day or another person would have written it. */
  const line = (more: Record<string, unknown> = {}) =>
    t.getModel('AuditLog').create({
      action: 'order.status',
      actor: { userId: adminId, role: 'admin', ip: '::1' },
      target: { kind: 'order', id: 'ORD-2026-000001' },
      changes: { status: { from: 'pending', to: 'confirmed' } },
      ...more,
    });

  const changePrice = (productId: string, variantId: string, price: number) =>
    t
      .http()
      .patch(`/products/${productId}/variants/${variantId}`)
      .set(shop.admin())
      .send({ price })
      .expect(200);

  it('says who and what by name, and which product a size belongs to', async () => {
    const { productId, variantId } = await shop.product({ name: 'Sun Hat' });
    await changePrice(productId, variantId, 9000);
    const { data, page, totalPages } = await get('?page=1&limit=1');
    expect({ page, totalPages }).toEqual({ page: 1, totalPages: 2 });
    expect(data).toHaveLength(1);
    const admin = await t.getModel<any>('User').findById(adminId);
    expect(data[0]).toMatchObject({
      action: 'variant.update',
      actor: { userId: adminId, name: admin.name, email: admin.email },
      target: { kind: 'variant', id: variantId, name: 'Sun Hat', productId },
    });
    expect((await get(`/${data[0].id}`)).data).toEqual(data[0]);
  });

  it('an unknown line is a 404', async () => {
    for (const id of [new Types.ObjectId().toString(), 'nope']) {
      await t.http().get(`/admin/audit/${id}`).set(shop.admin()).expect(404);
    }
  });

  it('things that are gone keep the name the line has, or none', async () => {
    const shopper = await registerShopper(t);
    const { email } = await t.getModel<any>('User').findById(shopper.userId);
    await t
      .http()
      .post(`/admin/users/${shopper.userId}/block`)
      .set(shop.admin())
      .expect(200);
    await t
      .http()
      .delete(`/users/${shopper.userId}`)
      .set(shop.admin())
      .expect(200);
    const { data } = await get('?page=1');
    expect(data[0]).toMatchObject({
      action: 'user.delete',
      target: { name: email, exists: false },
    });
    expect(data[1]).toMatchObject({
      action: 'user.block',
      target: { name: null, exists: false },
    });
  });

  it('categories in the changes come with their names', async () => {
    const make = async (body: Record<string, unknown>) =>
      (
        await t
          .http()
          .post('/categories')
          .set(shop.admin())
          .send(body)
          .expect(201)
      ).body.data.id as string;
    const baby = await make({ name: 'Baby', nameAr: 'بيبي' });
    const pajamas = await make({ name: 'Pajamas', parent: baby });
    await t
      .http()
      .patch(`/categories/${pajamas}`)
      .set(shop.admin())
      .send({ parent: null })
      .expect(200);
    const { data } = await get('?page=1&limit=2');
    const names = { [baby]: { name: 'Baby', nameAr: 'بيبي' } };
    expect(data[0]).toMatchObject({ action: 'category.update', names });
    expect(data[1]).toMatchObject({ action: 'category.create', names });
  });

  it('a coupon says if its value is a percentage or money', async () => {
    await t
      .http()
      .post('/admin/coupons')
      .set(shop.admin())
      .send({ code: 'EID20', type: 'percent', value: 20 })
      .expect(201);
    const { data } = await get('?page=1&search=eid');
    expect(data).toMatchObject([
      {
        action: 'coupon.create',
        target: { name: 'EID20', couponType: 'percent' },
      },
    ]);
  });

  it('search: by the thing, by who did it, by order number', async () => {
    const hat = await shop.product({ name: 'Sun Hat' });
    await changePrice(hat.productId, hat.variantId, 9000);
    await shop.product({ name: 'بيجامة أطفال' });
    await line();
    const other = await registerShopper(t);
    await t
      .getModel('User')
      .updateOne({ _id: other.userId }, { name: 'Mona Adel' });
    await line({
      actor: { userId: other.userId, role: 'admin', ip: null },
      target: { kind: 'order', id: 'ORD-2026-000002' },
    });

    expect(await targets('search=hat')).toEqual(['Sun Hat', 'Sun Hat']);
    expect(await targets(`search=${encodeURIComponent('بيجامه')}`)).toEqual([
      'بيجامة أطفال',
    ]);
    expect(await targets('search=000001')).toEqual(['ORD-2026-000001']);
    expect(await targets('search=mona')).toEqual(['ORD-2026-000002']);
    expect(await targets('search=.*')).toEqual([]);
  });

  it('search finds what was deleted, by the name in its line', async () => {
    await line({
      action: 'category.delete',
      target: { kind: 'category', id: new Types.ObjectId().toString() },
      changes: { name: 'Old Shoes', slug: 'old-shoes' },
    });
    expect(await targets('search=shoes')).toEqual(['Old Shoes']);
  });

  it('groups (a size is part of its product), with counts that follow the search and the days', async () => {
    const hat = await shop.product({ name: 'Sun Hat' });
    await changePrice(hat.productId, hat.variantId, 9000);
    await line();
    await line({ createdAt: new Date('2026-01-10T10:00:00Z') });
    await line({
      action: 'upload.cleanup',
      actor: { userId: null, role: 'system', ip: null },
      target: { kind: 'uploads', id: 'cleanup' },
    });

    expect(await targets('group=products')).toEqual(['Sun Hat', 'Sun Hat']);
    expect(await targets('group=system')).toEqual([null]);
    expect((await get('/group-counts?group=orders')).data).toEqual({
      total: 5,
      byGroup: {
        products: 2,
        orders: 2,
        users: 0,
        categories: 0,
        coupons: 0,
        reviews: 0,
        delivery: 0,
        system: 1,
      },
    });
    const day = 'from=2026-01-10T00:00:00Z&to=2026-01-11T00:00:00Z';
    expect((await get(`/group-counts?${day}`)).data.total).toBe(1);
    expect((await get('/group-counts?search=hat')).data.total).toBe(2);
    expect((await get(`?page=1&${day}`)).data).toHaveLength(1);
  });

  it('totals: what admins did today and in 7 days, refunds and deletions in 30', async () => {
    const ago = (days: number) => new Date(Date.now() - days * DAY_MS);
    await line();
    await line({ createdAt: ago(3) });
    await line({ createdAt: ago(10), action: 'order.refund' });
    await line({ createdAt: ago(40), action: 'order.refund' });
    await line({ createdAt: ago(20), action: 'product.archive' });
    await line({ createdAt: ago(20), action: 'user.delete' });
    // The nightly cleanup is not somebody's work.
    await line({
      action: 'upload.cleanup',
      actor: { userId: null, role: 'system', ip: null },
      target: { kind: 'uploads', id: 'cleanup' },
    });
    expect((await get('/totals')).data).toEqual({
      today: 1,
      week: 2,
      refunds: 1,
      deleted: 2,
    });
  });

  it('bad filters are a 400; shoppers get a 403', async () => {
    const shopper = await registerShopper(t);
    for (const bad of ['group=x', 'page=0', 'from=yesterday']) {
      await t.http().get(`/admin/audit?${bad}`).set(shop.admin()).expect(400);
    }
    for (const path of ['/totals', '/group-counts', '/x']) {
      await t
        .http()
        .get(`/admin/audit${path}`)
        .set(bearer(shopper.token))
        .expect(403);
    }
  });
});
