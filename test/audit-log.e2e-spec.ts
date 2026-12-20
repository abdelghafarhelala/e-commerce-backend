import { AuditService } from '../src/audit/audit.service';
import { ProductSummaryService } from '../src/products/product-summary.service';
import { Role } from '../src/users/enums/role.enum';
import { Gender } from '../src/users/enums/gender.enum';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

type Line = {
  action: string;
  target: { kind: string; id: string };
  actor: { userId: string | null; role: string; ip: string | null };
  changes?: Record<string, unknown>;
  requestId: string | null;
  createdAt: string;
};

/**
 * Phase 8, Step 7: the audit log. "Who changed this price, and when?"
 * One line per admin change, written in the SAME transaction as the change.
 */
describe('Audit log (e2e)', () => {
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
    adminId = String(
      (await t.getModel<any>('User').findOne({ role: 'admin' }).lean())._id,
    );
  });

  const lines = async (filter: Record<string, unknown> = {}) =>
    (await t
      .getModel<any>('AuditLog')
      .find(filter)
      .sort({ createdAt: 1, _id: 1 })
      .lean()) as unknown as Line[];

  /** Lines without the noise of the setup (the category made by init()). */
  const linesAfter = async (since: Date) =>
    lines({ createdAt: { $gt: since } });

  it('a price change: one line, with from/to, the admin from the token, and the request id', async () => {
    const { productId, variantId } = await shop.product({ price: 19999 });
    const since = new Date();
    const res = await t
      .http()
      .patch(`/products/${productId}/variants/${variantId}`)
      .set(shop.admin())
      .set('X-Request-Id', 'req-price-1')
      // "actor" in the body means nothing: the whitelist drops it.
      .send({ price: 100, actor: { userId: 'someone-else' } })
      .expect(200);
    expect(res.headers['x-request-id']).toBe('req-price-1');

    const found = await linesAfter(since);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      action: 'variant.update',
      target: { kind: 'variant', id: variantId },
      actor: { userId: adminId, role: 'admin' },
      changes: { price: { from: 19999, to: 100 } },
      requestId: 'req-price-1',
    });
    expect(found[0].actor.ip).toBeTruthy();
  });

  it('a request without X-Request-Id gets one, returned in the header and saved in the line', async () => {
    const since = new Date();
    const res = await t
      .http()
      .post('/categories')
      .set(shop.admin())
      .send({ name: 'Shoes' })
      .expect(201);
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const [line] = await linesAfter(since);
    expect(line).toMatchObject({
      action: 'category.create',
      target: { kind: 'category', id: res.body.data.id },
      requestId: res.headers['x-request-id'],
    });
  });

  it('a change that fails writes nothing (409 duplicate slug)', async () => {
    await shop.product({ name: 'First' });
    const { productId } = await shop.product({ name: 'Second' });
    const since = new Date();
    await t
      .http()
      .patch(`/products/${productId}`)
      .set(shop.admin())
      .send({ slug: 'first' })
      .expect(409);
    expect(await linesAfter(since)).toEqual([]);
  });

  it('only what really changed is listed (same value sent again: not a change)', async () => {
    const { productId } = await shop.product({ name: 'Mug', brand: 'Acme' });
    const since = new Date();
    await t
      .http()
      .patch(`/products/${productId}`)
      .set(shop.admin())
      .send({ name: 'Big Mug', brand: 'Acme' })
      .expect(200);
    const [line] = await linesAfter(since);
    expect(line.changes).toEqual({ name: { from: 'Mug', to: 'Big Mug' } });
  });

  it('stock: the movement, with the balance before and after', async () => {
    const { variantId } = await shop.product({ stock: 5 });
    const since = new Date();
    await t
      .http()
      .post(`/products/variants/${variantId}/inventory/adjust`)
      .set(shop.admin())
      .send({ quantity: -2, reason: 'broken in storage' })
      .expect(201);
    const [line] = await linesAfter(since);
    expect(line).toMatchObject({
      action: 'inventory.adjust',
      target: { kind: 'variant', id: variantId },
      changes: {
        stock: { from: 5, to: 3 },
        quantity: -2,
        reason: 'broken in storage',
      },
    });
  });

  it('users: a new role and a new password are logged, the password NEVER (only "changed")', async () => {
    const s = await registerShopper(t);
    const since = new Date();
    await t
      .http()
      .patch(`/users/${s.userId}`)
      .set(shop.admin())
      .send({ role: 'admin', password: 'blue horse battery staple' })
      .expect(200);
    const found = await linesAfter(since);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      action: 'user.update',
      target: { kind: 'user', id: s.userId },
      changes: {
        role: { from: 'user', to: 'admin' },
        password: 'changed',
      },
    });
    const all = JSON.stringify(await lines());
    expect(all).not.toContain('blue horse');
    expect(all).not.toContain('$2b$'); // no bcrypt hash either
  });

  it('users: create and delete by an admin (sign-up by a shopper is NOT logged)', async () => {
    const since = new Date();
    const s = await registerShopper(t); // the service, like POST /auth/register
    await t
      .http()
      .post('/auth/register')
      .send({
        name: 'Self Signup',
        email: 'self@test.com',
        password: 'blue horse battery',
        phone: '+201111111111',
        gender: Gender.Female,
      })
      .expect(201);
    const created = await t
      .http()
      .post('/users')
      .set(shop.admin())
      .send({
        name: 'By Admin',
        email: 'by-admin@test.com',
        password: 'blue horse battery',
        phone: '+201222222222',
        gender: Gender.Male,
        role: Role.User,
      })
      .expect(201);
    await t.http().delete(`/users/${s.userId}`).set(shop.admin()).expect(200);

    const found = await linesAfter(since);
    expect(found.map((l) => l.action)).toEqual(['user.create', 'user.delete']);
    expect(found[0].target.id).toBe(created.body.data.id);
    expect(JSON.stringify(found)).not.toContain('blue horse');
  });

  it("orders: an admin status change and an admin cancel; the shopper's own cancel is not logged", async () => {
    const { variantId } = await shop.product({ price: 10000 });
    const s = await shop.shopper();
    const place = async () => {
      await shop.addToCart(s.token, variantId);
      const res = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 15000 })
        .expect(201);
      return res.body.data.orderNumber as string;
    };
    const a = await place();
    const b = await place();
    const c = await place();
    const since = new Date();

    await t
      .http()
      .patch(`/admin/orders/${a}/status`)
      .set(shop.admin())
      .send({ status: 'confirmed' })
      .expect(200);
    await t
      .http()
      .patch(`/admin/orders/${b}/status`)
      .set(shop.admin())
      .send({ status: 'cancelled', reason: 'out of stock' })
      .expect(200);
    await t
      .http()
      .post(`/orders/${c}/cancel`)
      .set(bearer(s.token))
      .send({})
      .expect(200);

    const found = await linesAfter(since);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({
      action: 'order.status',
      target: { kind: 'order', id: a },
      changes: { status: { from: 'pending', to: 'confirmed' } },
    });
    expect(found[1]).toMatchObject({
      action: 'order.status',
      target: { kind: 'order', id: b },
      changes: {
        status: { from: 'pending', to: 'cancelled' },
        reason: 'out of stock',
      },
    });
  });

  it('orders: a refund', async () => {
    const pay = paymentHelpers(t, shop);
    const o = await pay.cardOrder();
    await pay
      .deliver({
        providerRef: o.providerRef,
        status: 'succeeded',
        amount: o.order.total,
      })
      .expect(200);
    const since = new Date();
    await t
      .http()
      .post(`/admin/orders/${o.order.orderNumber}/refund`)
      .set(shop.admin())
      .send({ reason: 'customer request' })
      .expect(200);
    const found = await linesAfter(since);
    expect(found.map((l) => l.action)).toEqual(['order.refund']);
    expect(found[0].changes).toMatchObject({
      // Paid card orders wait in "pending" for the admin to confirm them.
      status: { from: 'pending', to: 'cancelled' },
      paymentStatus: { from: 'paid', to: 'refund_pending' },
      reason: 'customer request',
    });
  });

  it('products: create, archive, variant add and delete, category delete', async () => {
    const since = new Date();
    const { productId, variantId } = await shop.product({ price: 5000 });
    const added = await t
      .http()
      .post(`/products/${productId}/variants`)
      .set(shop.admin())
      .send({ price: 6000, stock: 1, options: { size: 'L' } })
      .expect(201);
    await t
      .http()
      .delete(`/products/${productId}/variants/${variantId}`)
      .set(shop.admin())
      .expect(200);
    await t
      .http()
      .delete(`/products/${productId}`)
      .set(shop.admin())
      .expect(200);
    const category = await t
      .http()
      .post('/categories')
      .set(shop.admin())
      .send({ name: 'Temporary' })
      .expect(201);
    await t
      .http()
      .delete(`/categories/${category.body.data.id}`)
      .set(shop.admin())
      .expect(200);

    const found = await linesAfter(since);
    expect(found.map((l) => `${l.action} ${l.target.kind}`)).toEqual([
      'product.create product',
      'variant.create variant',
      'variant.delete variant',
      'product.archive product', // published: archived, not deleted
      'category.create category',
      'category.delete category',
    ]);
    expect(found[1].target.id).toBe(added.body.data.id);
  });

  it('shopper actions are normal traffic, not audit lines', async () => {
    const since = new Date();
    const { variantId } = await shop.product();
    const afterSetup = new Date();
    const s = await shop.shopper();
    await shop.addToCart(s.token, variantId);
    await shop
      .checkout(s.token, { addressId: s.addressId, expectedTotal: 15000 })
      .expect(201);
    await t
      .http()
      .patch('/users/me')
      .set(bearer(s.token))
      .send({ name: 'New' })
      .expect(200);
    expect((await linesAfter(since)).length).toBe(1); // product.create only
    expect(await linesAfter(afterSetup)).toEqual([]);
  });

  it('the uploads cleanup run is logged (with its counts)', async () => {
    const since = new Date();
    await t
      .http()
      .post('/admin/uploads/cleanup')
      .set(shop.admin())
      .send({ dryRun: true })
      .expect(200);
    const [line] = await linesAfter(since);
    expect(line).toMatchObject({
      action: 'upload.cleanup',
      target: { kind: 'uploads', id: 'cleanup' },
      changes: { dryRun: true, deleted: 0 },
    });
  });

  describe('GET /admin/audit', () => {
    it('filters by target and by actor, newest first, with cursor paging', async () => {
      const { productId, variantId } = await shop.product({ price: 1000 });
      for (const price of [1100, 1200, 1300]) {
        await t
          .http()
          .patch(`/products/${productId}/variants/${variantId}`)
          .set(shop.admin())
          .send({ price })
          .expect(200);
      }
      const first = await t
        .http()
        .get(`/admin/audit?targetKind=variant&targetId=${variantId}&limit=2`)
        .set(shop.admin())
        .expect(200);
      const prices = (r: typeof first) =>
        (r.body.data as Line[]).map(
          (l) => (l.changes!.price as { to: number }).to,
        );
      expect(prices(first)).toEqual([1300, 1200]);
      expect(first.body.hasMore).toBe(true);

      const second = await t
        .http()
        .get(
          `/admin/audit?targetKind=variant&targetId=${variantId}&limit=2&after=${first.body.nextCursor}`,
        )
        .set(shop.admin())
        .expect(200);
      expect(prices(second)).toEqual([1100]);
      expect(second.body.hasMore).toBe(false);

      const byActor = await t
        .http()
        .get(`/admin/audit?actor=${adminId}`)
        .set(shop.admin())
        .expect(200);
      expect(byActor.body.data.length).toBeGreaterThanOrEqual(5); // category, product, 3 prices
      const byNobody = await t
        .http()
        .get(`/admin/audit?actor=000000000000000000000000`)
        .set(shop.admin())
        .expect(200);
      expect(byNobody.body.data).toEqual([]);
    });

    it('shoppers get 403', async () => {
      const s = await registerShopper(t);
      await t.http().get('/admin/audit').set(bearer(s.token)).expect(403);
    });

    it('bad filters are 400 (not a query with an operator)', async () => {
      await t
        .http()
        .get('/admin/audit?actor=nope')
        .set(shop.admin())
        .expect(400);
      await t
        .http()
        .get('/admin/audit?targetKind=a%20b')
        .set(shop.admin())
        .expect(400);
    });
  });

  it('lines are kept 1 year (TTL index), then MongoDB deletes them', async () => {
    const indexes = await t.getModel<any>('AuditLog').collection.indexes();
    const ttl = indexes.find((i) => i.expireAfterSeconds !== undefined);
    expect(ttl).toMatchObject({
      key: { createdAt: 1 },
      expireAfterSeconds: 365 * 24 * 60 * 60,
    });
  });
});

describe('Audit log: same transaction as the change (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp({
      // The audit line can't be written: the change must not happen either.
      override: (b) =>
        b.overrideProvider(AuditService).useFactory({
          factory: () => ({
            record: () => Promise.reject(new Error('audit store down')),
          }),
        }),
    });
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    // init() creates a category: with this broken audit, it can't.
    await t.loginAsAdmin();
  });

  it('no line, no change: the price stays as it was', async () => {
    const admin = bearer(await t.loginAsAdmin());
    const category = await t
      .getModel<any>('Category')
      .create({ name: 'C', slug: 'c' });
    const [product] = await t.getModel<any>('Product').create([
      {
        name: 'P',
        slug: 'p',
        searchText: 'p',
        category: category._id,
        status: 'published',
      },
    ]);
    const [variant] = await t.getModel<any>('ProductVariant').create([
      {
        product: product._id,
        sku: 'P_1',
        price: 5000,
        stock: 1,
        options: {},
      },
    ]);
    await t
      .http()
      .patch(`/products/${product._id}/variants/${variant._id}`)
      .set(admin)
      .send({ price: 1 })
      .expect(500);
    const after = await t
      .getModel<any>('ProductVariant')
      .findById(variant._id)
      .lean();
    expect((after as { price: number }).price).toBe(5000);
    expect(shop).toBeDefined();
  });
});

describe('Audit log: rolled back with the change (e2e)', () => {
  let t: TestContext;
  let failRefresh = false;

  beforeAll(async () => {
    t = await createTestApp({
      // A step AFTER the audit line fails: the whole change rolls back, and
      // the line with it. (A line about a change that never happened lies.)
      override: (b) =>
        b.overrideProvider(ProductSummaryService).useFactory({
          inject: [],
          factory: () => ({
            refresh: () =>
              failRefresh
                ? Promise.reject(new Error('summary failed'))
                : Promise.resolve(),
            afterStockChange: () => Promise.resolve(),
          }),
        }),
    });
  });
  afterAll(() => t.close());

  it('the line written before the failure is gone too', async () => {
    await t.resetDb();
    const shop = shopHelpers(t);
    await shop.init();
    const { productId, variantId } = await shop.product({ price: 5000 });
    const since = new Date();
    failRefresh = true;
    await t
      .http()
      .patch(`/products/${productId}/variants/${variantId}`)
      .set(shop.admin())
      .send({ price: 1 })
      .expect(500);
    failRefresh = false;
    const lines = await t
      .getModel<any>('AuditLog')
      .find({ createdAt: { $gt: since } })
      .lean();
    expect(lines).toEqual([]);
    const variant = await t
      .getModel<any>('ProductVariant')
      .findById(variantId)
      .lean();
    expect((variant as { price: number }).price).toBe(5000);
  });
});
