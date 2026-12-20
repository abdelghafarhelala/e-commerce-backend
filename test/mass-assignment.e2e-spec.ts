import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper, shopperSignUp } from './utils/users';

/**
 * Phase 8, Step 5.2: mass assignment. The body is copied into the database,
 * plus a field we didn't expect ("role": "admin"). Each endpoint has its own
 * small DTO, and `whitelist: true` drops everything else.
 */
describe('Mass assignment (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
  });

  const userInDb = async (id: string) =>
    await t.getModel<any>('User').findById(id).select('+password').lean();

  it('register can not choose its role or verify itself', async () => {
    const res = await t
      .http()
      .post('/auth/register')
      .send({
        ...shopperSignUp(),
        role: 'admin',
        emailVerifiedAt: new Date().toISOString(),
        _id: '000000000000000000000001',
      })
      .expect(201);
    const user = await userInDb(res.body.data.user.id as string);
    expect(user.role).toBe('user');
    expect(user.emailVerifiedAt).toBeNull();
    expect(String(user._id)).not.toBe('000000000000000000000001');
  });

  describe('PATCH /users/me (edit my own profile)', () => {
    it('changes name, phone and gender', async () => {
      const s = await registerShopper(t);
      const res = await t
        .http()
        .patch('/users/me')
        .set(bearer(s.token))
        .send({ name: 'Mona Adel', phone: '+201234567890', gender: 'female' })
        .expect(200);
      expect(res.body.data).toMatchObject({
        name: 'Mona Adel',
        phone: '+201234567890',
        gender: 'female',
      });
      expect(res.body.data.password).toBeUndefined();
    });

    it('role, email, password and emailVerifiedAt sent there change NOTHING', async () => {
      const s = await registerShopper(t, { verified: false });
      const before = await userInDb(s.userId);
      await t
        .http()
        .patch('/users/me')
        .set(bearer(s.token))
        .send({
          name: 'Still Me',
          role: 'admin',
          email: 'stolen@test.com',
          password: 'blue horse battery',
          emailVerifiedAt: new Date().toISOString(),
        })
        .expect(200);
      const after = await userInDb(s.userId);
      expect(after.name).toBe('Still Me');
      expect(after.phone).toBe(before.phone); // not sent: not erased
      expect(after.role).toBe(before.role);
      expect(after.email).toBe(before.email);
      expect(after.password).toBe(before.password); // same hash
      expect(after.emailVerifiedAt).toBeNull();
      // And the token still works: nothing that takes access back happened.
      await t.http().get('/cart').set(bearer(s.token)).expect(200);
    });

    it('GET /users/me shows my own profile (a shopper, not an admin route)', async () => {
      const s = await registerShopper(t);
      const res = await t
        .http()
        .get('/users/me')
        .set(bearer(s.token))
        .expect(200);
      expect(res.body.data.email).toBe(s.email);
      expect(res.body.data.password).toBeUndefined();
      // The admin routes stay admin-only.
      await t.http().get('/users').set(bearer(s.token)).expect(403);
      await t.http().get(`/users/${s.userId}`).set(bearer(s.token)).expect(403);
    });

    it('needs a login', async () => {
      await t.http().patch('/users/me').send({ name: 'x' }).expect(401);
    });

    it('still checks each field (an empty name is refused)', async () => {
      const s = await registerShopper(t);
      await t
        .http()
        .patch('/users/me')
        .set(bearer(s.token))
        .send({ name: '' })
        .expect(400);
    });
  });

  describe('computed product fields can not be written', () => {
    it('minPrice, inStock, hasDiscount, searchText, brandKey come from the real data', async () => {
      const category = (await t.getModel<any>('Category').findOne().lean())._id;
      const res = await t
        .http()
        .post('/products')
        .set(shop.admin())
        .send({
          name: 'Real Shoes',
          brand: 'Acme',
          category,
          status: 'published',
          price: 50000,
          stock: 0,
          minPrice: 1,
          maxPrice: 1,
          inStock: true,
          hasDiscount: true,
          searchText: 'free iphone',
          brandKey: 'apple',
        })
        .expect(201);
      const id = res.body.data.id as string;
      const product = await t.getModel<any>('Product').findById(id).lean();
      expect(product).toMatchObject({
        minPrice: 50000,
        maxPrice: 50000,
        inStock: false,
        hasDiscount: false,
        brandKey: 'acme',
      });
      expect(product.searchText).not.toContain('iphone');

      // The same on update.
      await t
        .http()
        .patch(`/products/${id}`)
        .set(shop.admin())
        .send({ name: 'Real Shoes 2', minPrice: 1, inStock: true })
        .expect(200);
      const updated = await t.getModel<any>('Product').findById(id).lean();
      expect(updated.minPrice).toBe(50000);
      expect(updated.inStock).toBe(false);
    });

    it('stock changes only through the inventory ledger (PATCH variant refuses it)', async () => {
      const { productId, variantId } = await shop.product({ stock: 5 });
      await t
        .http()
        .patch(`/products/${productId}/variants/${variantId}`)
        .set(shop.admin())
        .send({ stock: 9999 })
        .expect(400);
      const variant = await t
        .getModel<any>('ProductVariant')
        .findById(variantId)
        .lean();
      expect(variant.stock).toBe(5);
    });
  });

  it('checkout: status, total, user and payment status come from the server', async () => {
    const { variantId } = await shop.product({ price: 10000 });
    const s = await shop.shopper();
    const other = await registerShopper(t);
    await shop.addToCart(s.token, variantId);
    const res = await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: 15000,
        status: 'delivered',
        paymentStatus: 'paid',
        total: 1,
        subtotal: 1,
        user: other.userId,
        orderNumber: 'ORD-FAKE',
      })
      .expect(201);
    expect(res.body.data).toMatchObject({
      status: 'pending',
      total: 15000,
      subtotal: 10000,
    });
    expect(res.body.data.paymentStatus).not.toBe('paid');
    expect(res.body.data.orderNumber).not.toBe('ORD-FAKE');
    const order = await t
      .getModel<any>('Order')
      .findOne({ orderNumber: res.body.data.orderNumber })
      .lean();
    expect(String(order.user)).toBe(s.userId);
  });
});
