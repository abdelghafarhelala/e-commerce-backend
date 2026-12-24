import { getConnectionToken } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { createTestApp, TestContext } from './utils/test-app';

const SHOPPER = {
  email: 'shopper@test.com',
  password: 'User12345',
  name: 'Shopper',
  phone: '+201333333333',
  gender: 'male',
};

describe('Cart (e2e)', () => {
  let t: TestContext;
  let adminToken: string;
  let categoryId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    adminToken = await t.loginAsAdmin();
    categoryId = await t.createCategory(adminToken);
  });
  afterAll(() => t.close());

  const admin = () => ({ Authorization: `Bearer ${adminToken}` });

  /** Creates a published product with one variant; returns ids. */
  async function product(
    opts: {
      price?: number;
      stock?: number;
      status?: string;
      name?: string;
    } = {},
  ) {
    const res = await t
      .http()
      .post('/products')
      .set(admin())
      .send({
        name: opts.name ?? `Item ${new Types.ObjectId().toString()}`,
        category: categoryId,
        status: opts.status ?? 'published',
        price: opts.price ?? 10000,
        stock: opts.stock ?? 50,
      })
      .expect(201);
    return {
      productId: res.body.data.id as string,
      variantId: res.body.data.variants[0].id as string,
    };
  }

  async function shopperToken(): Promise<string> {
    const res = await t.http().post('/auth/register').send(SHOPPER).expect(201);
    return res.body.data.accessToken as string;
  }

  const add = (
    headers: Record<string, string>,
    variantId: string,
    quantity = 1,
  ) => t.http().post('/cart/items').set(headers).send({ variantId, quantity });

  // ---------------------------------------------------------------- Step 3

  describe('who owns the cart', () => {
    it('a guest without a token gets an empty cart (GET creates nothing)', async () => {
      const res = await t.http().get('/cart').expect(200);
      expect(res.body.data.items).toEqual([]);
      expect(res.body.data.subtotal).toBe(0);
      expect(await t.getModel('Cart').countDocuments()).toBe(0);
    });

    it('the first guest add creates a cart and returns a secret cart token', async () => {
      const { variantId } = await product();
      const res = await add({}, variantId, 2).expect(201);
      const token = res.body.data.cartToken as string;

      expect(token.length).toBeGreaterThanOrEqual(40);
      const cart = await t
        .http()
        .get('/cart')
        .set('X-Cart-Token', token)
        .expect(200);
      expect(cart.body.data.items[0].quantity).toBe(2);
      expect(cart.body.data).not.toHaveProperty('cartToken');

      // Only the hash is stored.
      const raw = await t.getModel('Cart').collection.findOne({});
      expect(JSON.stringify(raw)).not.toContain(token);
    });

    it('many guest carts can exist (partial unique index, not null collisions)', async () => {
      const { variantId } = await product();
      await add({}, variantId).expect(201);
      await add({}, variantId).expect(201);
      await add({}, variantId).expect(201);
      expect(await t.getModel('Cart').countDocuments()).toBe(3);
    });

    it('an unknown cart token is a 404 (the app should drop it)', async () => {
      await t.http().get('/cart').set('X-Cart-Token', 'nope').expect(404);
    });

    it('a logged-in user gets their own cart; an INVALID token is 401, not a guest cart', async () => {
      const token = await shopperToken();
      const { variantId } = await product();
      await add({ Authorization: `Bearer ${token}` }, variantId, 3).expect(201);

      const res = await t
        .http()
        .get('/cart')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(res.body.data.items[0].quantity).toBe(3);

      await t
        .http()
        .get('/cart')
        .set('Authorization', 'Bearer garbage')
        .expect(401);
    });

    it('10 parallel first adds for a user create ONE cart (unique index + upsert)', async () => {
      const token = await shopperToken();
      const { variantId } = await product();
      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          add({ Authorization: `Bearer ${token}` }, variantId, 1),
        ),
      );
      expect(results.every((r) => r.status === 201)).toBe(true);
      expect(await t.getModel('Cart').countDocuments()).toBe(1);
    });
  });

  // ---------------------------------------------------------------- Step 4

  describe('add / update / remove', () => {
    it('ignores a price sent by the client', async () => {
      const { variantId } = await product({ price: 25000 });
      const res = await t
        .http()
        .post('/cart/items')
        .send({ variantId, quantity: 1, price: 1 })
        .expect(201);
      expect(res.body.data.items[0].unitPrice).toBe(25000);
      expect(res.body.data.subtotal).toBe(25000);
    });

    it('rejects a draft product, a bad quantity and more than the stock', async () => {
      const draft = await product({ status: 'draft' });
      await add({}, draft.variantId).expect(400);

      const { variantId } = await product({ stock: 3 });
      await add({}, variantId, 0).expect(400);
      await add({}, variantId, 100).expect(400);
      await add({}, variantId, 1.5).expect(400);
      const res = await add({}, variantId, 4).expect(400);
      expect(res.body.message).toMatch(/3/);
    });

    it('10 parallel adds of the same variant => ONE line with quantity 10', async () => {
      const { variantId } = await product({ stock: 50 });
      const first = await add({}, variantId, 1).expect(201);
      const headers = { 'X-Cart-Token': first.body.data.cartToken as string };

      const results = await Promise.all(
        Array.from({ length: 10 }, () => add(headers, variantId, 1)),
      );
      expect(results.every((r) => r.status === 201)).toBe(true);

      const cart = await t.http().get('/cart').set(headers).expect(200);
      expect(cart.body.data.items).toHaveLength(1);
      expect(cart.body.data.items[0].quantity).toBe(11);
    });

    it('PATCH sets the quantity, 0 removes, DELETE removes, DELETE /cart empties', async () => {
      const a = await product();
      const b = await product();
      const first = await add({}, a.variantId, 1).expect(201);
      const headers = { 'X-Cart-Token': first.body.data.cartToken as string };
      await add(headers, b.variantId, 1).expect(201);

      let res = await t
        .http()
        .patch(`/cart/items/${a.variantId}`)
        .set(headers)
        .send({ quantity: 5 })
        .expect(200);
      expect(
        res.body.data.items.find((i: any) => i.variantId === a.variantId)
          .quantity,
      ).toBe(5);

      res = await t
        .http()
        .patch(`/cart/items/${a.variantId}`)
        .set(headers)
        .send({ quantity: 0 })
        .expect(200);
      expect(res.body.data.items).toHaveLength(1);

      res = await t
        .http()
        .delete(`/cart/items/${b.variantId}`)
        .set(headers)
        .expect(200);
      expect(res.body.data.items).toHaveLength(0);

      await add(headers, b.variantId, 2).expect(201);
      res = await t.http().delete('/cart').set(headers).expect(200);
      expect(res.body.data.items).toHaveLength(0);
    });

    it('PATCH on a variant that is not in the cart is a 404', async () => {
      const a = await product();
      const b = await product();
      const first = await add({}, a.variantId, 1).expect(201);
      await t
        .http()
        .patch(`/cart/items/${b.variantId}`)
        .set('X-Cart-Token', first.body.data.cartToken)
        .send({ quantity: 2 })
        .expect(404);
    });

    it('caps a cart at 50 lines', async () => {
      const first = await product();
      const created = await add({}, first.variantId).expect(201);
      const headers = { 'X-Cart-Token': created.body.data.cartToken as string };
      for (let i = 0; i < 49; i++) {
        const p = await product();
        await add(headers, p.variantId).expect(201);
      }
      const extra = await product();
      const res = await add(headers, extra.variantId).expect(400);
      expect(res.body).toMatchObject({ code: 'CART_FULL', data: { max: 50 } });
    });
  });

  // ---------------------------------------------------------------- Step 5

  describe('reading the cart (recompute from the database)', () => {
    it('shows PRICE_CHANGED, OUT_OF_STOCK, ITEM_UNAVAILABLE and counts only ok lines', async () => {
      const priced = await product({ price: 14000, stock: 10 });
      const soldOut = await product({ price: 5000, stock: 2 });
      const archived = await product({ price: 7000, stock: 10 });
      const fine = await product({ price: 1000, stock: 10 });

      const first = await add({}, priced.variantId, 2).expect(201);
      const headers = { 'X-Cart-Token': first.body.data.cartToken as string };
      await add(headers, soldOut.variantId, 2).expect(201);
      await add(headers, archived.variantId, 1).expect(201);
      await add(headers, fine.variantId, 3).expect(201);

      // The world changes while the items sit in the cart:
      await t
        .http()
        .patch(`/products/${priced.productId}/variants/${priced.variantId}`)
        .set(admin())
        .send({ price: 15050 })
        .expect(200);
      await t
        .http()
        .post(`/products/variants/${soldOut.variantId}/inventory/adjust`)
        .set(admin())
        .send({ quantity: -2 })
        .expect(201);
      await t
        .http()
        .patch(`/products/${archived.productId}`)
        .set(admin())
        .send({ status: 'archived' })
        .expect(200);

      const res = await t.http().get('/cart').set(headers).expect(200);
      const cart = res.body.data;
      const byVariant = (id: string) =>
        cart.items.find((i: any) => i.variantId === id);

      expect(byVariant(priced.variantId).status).toBe('ok');
      expect(byVariant(priced.variantId).unitPrice).toBe(15050);
      expect(byVariant(soldOut.variantId).status).toBe('out_of_stock');
      expect(byVariant(archived.variantId).status).toBe('unavailable');
      expect(byVariant(fine.variantId).status).toBe('ok');

      const codes = cart.notices.map((n: any) => n.code).sort();
      expect(codes).toEqual([
        'ITEM_UNAVAILABLE',
        'OUT_OF_STOCK',
        'PRICE_CHANGED',
      ]);
      const changed = cart.notices.find((n: any) => n.code === 'PRICE_CHANGED');
      expect(changed).toMatchObject({ oldPrice: 14000, newPrice: 15050 });

      // Only ok lines: 2 x 15050 + 3 x 1000
      expect(cart.subtotal).toBe(33100);
      expect(cart.itemCount).toBe(5);
      expect(cart.currency).toBe('EGP');
    });

    it('marks QUANTITY_EXCEEDS_STOCK when stock dropped below the quantity', async () => {
      const p = await product({ stock: 5 });
      const first = await add({}, p.variantId, 4).expect(201);
      await t
        .http()
        .post(`/products/variants/${p.variantId}/inventory/adjust`)
        .set(admin())
        .send({ quantity: -3 })
        .expect(201);
      const res = await t
        .http()
        .get('/cart')
        .set('X-Cart-Token', first.body.data.cartToken)
        .expect(200);
      expect(res.body.data.items[0].status).toBe('insufficient_stock');
      expect(res.body.data.notices[0]).toMatchObject({
        code: 'QUANTITY_EXCEEDS_STOCK',
        available: 2,
      });
    });

    it('GET /cart does not modify the stored cart', async () => {
      const p = await product({ price: 14000 });
      const first = await add({}, p.variantId, 1).expect(201);
      await t
        .http()
        .patch(`/products/${p.productId}/variants/${p.variantId}`)
        .set(admin())
        .send({ price: 20000 })
        .expect(200);
      await t
        .http()
        .get('/cart')
        .set('X-Cart-Token', first.body.data.cartToken)
        .expect(200);
      const raw = await t.getModel<any>('Cart').findOne().lean();
      expect(raw.items[0].priceAtAdd).toBe(14000);
    });

    it('uses a constant number of queries, whatever the number of items (no N+1)', async () => {
      const first = await product();
      const created = await add({}, first.variantId).expect(201);
      const headers = { 'X-Cart-Token': created.body.data.cartToken as string };
      for (let i = 0; i < 9; i++) {
        const p = await product();
        await add(headers, p.variantId).expect(201);
      }

      const connection = t.app.get<Connection>(getConnectionToken());
      const queries: string[] = [];
      connection.set('debug', (collection: string, method: string) => {
        queries.push(`${collection}.${method}`);
      });
      try {
        const res = await t.http().get('/cart').set(headers).expect(200);
        expect(res.body.data.items).toHaveLength(10);
      } finally {
        connection.set('debug', false);
      }
      // 1 cart + 1 variants ($in) + 1 products ($in)
      // Guard against a silently broken counter (0 would also be <= 3).
      expect(queries.length).toBeGreaterThanOrEqual(3);
      expect(queries.length).toBeLessThanOrEqual(3);
    });
  });

  // -------------------------------------------- For the website's cart page

  describe('what the cart page needs', () => {
    it('says how many are left, only when they are few', async () => {
      const few = await product({ stock: 3 });
      const many = await product({ stock: 4 });
      const first = await add({}, few.variantId).expect(201);
      const headers = { 'X-Cart-Token': first.body.data.cartToken as string };
      const res = await add(headers, many.variantId).expect(201);
      expect(res.body.data.items.map((i: any) => i.lastOnes)).toEqual([
        3,
        null,
      ]);
    });

    it('counts the delivery like checkout does', async () => {
      const empty = await t.http().get('/cart').expect(200);
      expect(empty.body.data).toMatchObject({
        shippingFee: 0,
        total: 0,
        freeShippingThreshold: 100000,
      });

      const p = await product({ price: 40000 });
      const first = await add({}, p.variantId, 2).expect(201);
      expect(first.body.data).toMatchObject({
        subtotal: 80000,
        shippingFee: 5000,
        total: 85000,
      });
      const headers = { 'X-Cart-Token': first.body.data.cartToken as string };
      const more = await add(headers, p.variantId).expect(201);
      expect(more.body.data).toMatchObject({ shippingFee: 0, total: 120000 });
    });

    it('nothing in it can be bought: nothing to pay, no delivery either', async () => {
      const p = await product({ stock: 1 });
      const first = await add({}, p.variantId).expect(201);
      await t
        .http()
        .post(`/products/variants/${p.variantId}/inventory/adjust`)
        .set(admin())
        .send({ quantity: -1 })
        .expect(201);
      const res = await t
        .http()
        .get('/cart')
        .set('X-Cart-Token', first.body.data.cartToken as string)
        .expect(200);
      expect(res.body.data).toMatchObject({ shippingFee: 0, total: 0 });
      expect(res.body.data.items[0].lastOnes).toBeNull();
    });

    it('every "no" has a code', async () => {
      const draft = await product({ status: 'draft' });
      const none = await product({ stock: 0 });
      const three = await product({ stock: 3 });
      const lots = await product({ stock: 500 });
      const refused = async (
        id: string,
        quantity: number,
        code: string,
        data: object | null,
      ) => {
        const res = await add({}, id, quantity).expect(400);
        expect(res.body).toMatchObject({ code, data });
      };
      await refused(draft.variantId, 1, 'ITEM_UNAVAILABLE', null);
      await refused(none.variantId, 1, 'OUT_OF_STOCK', null);
      await refused(three.variantId, 4, 'NOT_ENOUGH_STOCK', { available: 3 });

      const full = await add({}, lots.variantId, 99).expect(201);
      const res = await add(
        { 'X-Cart-Token': full.body.data.cartToken as string },
        lots.variantId,
      ).expect(400);
      expect(res.body).toMatchObject({
        code: 'CART_LINE_LIMIT',
        data: { max: 99 },
      });
    });
  });

  // ---------------------------------------------------------------- Step 6

  describe('merge the guest cart on login', () => {
    it('sums shared lines, keeps the others, deletes the guest cart, and is safe to call twice', async () => {
      const a = await product({ stock: 10 });
      const b = await product({ stock: 10 });
      const c = await product({ stock: 10 });
      const token = await shopperToken();
      const user = { Authorization: `Bearer ${token}` };

      // User cart from "last week": {A: 1, C: 1}
      await add(user, a.variantId, 1).expect(201);
      await add(user, c.variantId, 1).expect(201);
      // Guest cart: {A: 2, B: 1}
      const guest = await add({}, a.variantId, 2).expect(201);
      const cartToken = guest.body.data.cartToken as string;
      await add({ 'X-Cart-Token': cartToken }, b.variantId, 1).expect(201);

      const merge = () =>
        t.http().post('/cart/merge').set(user).set('X-Cart-Token', cartToken);

      const res = await merge().expect(200);
      const qty = (id: string) =>
        res.body.data.items.find((i: any) => i.variantId === id)?.quantity;
      expect(qty(a.variantId)).toBe(3);
      expect(qty(b.variantId)).toBe(1);
      expect(qty(c.variantId)).toBe(1);
      expect(await t.getModel('Cart').countDocuments()).toBe(1);

      // The app retries (timeout): nothing changes.
      const again = await merge().expect(200);
      const qtyAgain = (id: string) =>
        again.body.data.items.find((i: any) => i.variantId === id)?.quantity;
      expect(qtyAgain(a.variantId)).toBe(3);
    });

    it('caps a merged quantity at the stock and says so', async () => {
      const a = await product({ stock: 4 });
      const token = await shopperToken();
      const user = { Authorization: `Bearer ${token}` };
      await add(user, a.variantId, 3).expect(201);
      const guest = await add({}, a.variantId, 3).expect(201);

      const res = await t
        .http()
        .post('/cart/merge')
        .set(user)
        .set('X-Cart-Token', guest.body.data.cartToken)
        .expect(200);
      expect(res.body.data.items[0].quantity).toBe(4);
      expect(res.body.data.notices.map((n: any) => n.code)).toContain(
        'QUANTITY_CAPPED_ON_MERGE',
      );
    });

    it('requires a JWT and a cart token', async () => {
      await t.http().post('/cart/merge').set('X-Cart-Token', 'x').expect(401);
      const token = await shopperToken();
      await t
        .http()
        .post('/cart/merge')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);
    });
  });

  // ---------------------------------------------------------------- Step 7

  describe('expiry', () => {
    it('has a TTL index on expiresAt and partial unique indexes', async () => {
      const indexes = await t.getModel('Cart').collection.indexes();
      const ttl = indexes.find((i) => i.key.expiresAt === 1);
      expect(ttl?.expireAfterSeconds).toBe(0);
      const userIdx = indexes.find((i) => i.key.user === 1);
      expect(userIdx?.unique).toBe(true);
      expect(userIdx?.partialFilterExpression).toBeDefined();
    });

    it('every change pushes expiresAt forward (sliding expiry)', async () => {
      const p = await product();
      const first = await add({}, p.variantId, 1).expect(201);
      const carts = t.getModel<any>('Cart');
      await carts.updateOne({}, { expiresAt: new Date(Date.now() + 60_000) });

      await add(
        { 'X-Cart-Token': first.body.data.cartToken },
        p.variantId,
        1,
      ).expect(201);
      const raw = await carts.findOne().lean();
      const sixDays = 6 * 24 * 60 * 60 * 1000;
      expect(raw.expiresAt.getTime()).toBeGreaterThan(Date.now() + sixDays);
    });

    it('treats an expired (not yet deleted) guest cart as missing', async () => {
      const p = await product();
      const first = await add({}, p.variantId, 1).expect(201);
      await t
        .getModel('Cart')
        .updateOne({}, { expiresAt: new Date(Date.now() - 1000) });
      await t
        .http()
        .get('/cart')
        .set('X-Cart-Token', first.body.data.cartToken)
        .expect(404);
    });
  });
});
