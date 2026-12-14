import { Model } from 'mongoose';
import { CartService } from '../src/cart/cart.service';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** Phase 3, Steps 4 and 5: the checkout transaction and idempotency keys. */
describe('Checkout (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => t.close());

  const variants = () => t.getModel<{ stock: number }>('ProductVariant');
  const orders = () => t.getModel<any>('Order');
  const movements = () => t.getModel<any>('InventoryMovement');
  const stockOf = async (id: string) =>
    (await variants().findById(id).lean())?.stock;

  describe('input and preconditions', () => {
    it('requires login and an Idempotency-Key', async () => {
      await t.http().post('/checkout').send({}).expect(401);
      const s = await shop.shopper();
      const res = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 0 }, null)
        .expect(400);
      expect(res.body.message).toMatch(/Idempotency-Key/);
    });

    it('an empty cart is 400 CART_EMPTY', async () => {
      const s = await shop.shopper();
      const res = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 5000 })
        .expect(400);
      expect(res.body.code).toBe('CART_EMPTY');
    });

    it("someone else's address is a 404", async () => {
      const a = await shop.shopper();
      const b = await shop.shopper();
      const p = await shop.product();
      await shop.addToCart(b.token, p.variantId);
      await shop
        .checkout(b.token, { addressId: a.addressId, expectedTotal: 15000 })
        .expect(404);
    });
  });

  describe('happy path', () => {
    it('creates a snapshotted order, takes stock, writes the ledger and empties the cart', async () => {
      const s = await shop.shopper();
      const a = await shop.product({
        price: 15050,
        stock: 10,
        name: 'Blue Shirt',
      });
      const b = await shop.product({ price: 2000, stock: 5 });
      await shop.addToCart(s.token, a.variantId, 2);
      await shop.addToCart(s.token, b.variantId, 1);
      const expectedTotal = await shop.shownTotal(s.token); // 32100 + 5000

      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal,
          notes: 'Ring twice',
        })
        .expect(201);
      const order = res.body.data;

      expect(order.orderNumber).toMatch(/^ORD-\d{4}-\d{6}$/);
      expect(order.status).toBe('pending');
      expect(order.subtotal).toBe(32100);
      expect(order.shippingFee).toBe(5000);
      expect(order.total).toBe(37100);
      expect(order.total).toBe(expectedTotal);
      expect(order.paymentMethod).toBe('cod');
      expect(order.notes).toBe('Ring twice');
      expect(order.shippingAddress.city).toBe('Nasr City');
      expect(order).not.toHaveProperty('idempotencyKey');
      expect(order).not.toHaveProperty('requestHash');
      const line = order.items.find((i: any) => i.variant === a.variantId);
      expect(line).toMatchObject({
        name: 'Blue Shirt',
        unitPrice: 15050,
        finalUnitPrice: 15050,
        quantity: 2,
        lineTotal: 30100,
      });
      expect(order.statusHistory).toHaveLength(1);
      expect(order.statusHistory[0]).toMatchObject({
        from: null,
        to: 'pending',
        byRole: 'user',
      });

      expect(await stockOf(a.variantId)).toBe(8);
      expect(await stockOf(b.variantId)).toBe(4);

      const sales = await movements()
        .find({ type: 'sale', refId: order.orderNumber })
        .lean();
      expect(sales).toHaveLength(2);
      expect(
        sales.find((m: any) => String(m.variant) === a.variantId),
      ).toMatchObject({
        quantity: -2,
        balanceAfter: 8,
        refType: 'order',
      });

      const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
      expect(cart.body.data.items).toHaveLength(0);
    });

    it('shipping is free from 1000 EGP', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ price: 100000 });
      await shop.addToCart(s.token, p.variantId);
      const res = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 100000 })
        .expect(201);
      expect(res.body.data.shippingFee).toBe(0);
    });
  });

  describe('protecting the customer and the stock', () => {
    it('a total the customer did not see is 409 TOTAL_CHANGED, and nothing changes', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ price: 10000, stock: 5 });
      await shop.addToCart(s.token, p.variantId);
      const res = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 14000 })
        .expect(409);
      expect(res.body.code).toBe('TOTAL_CHANGED');
      expect(res.body.data).toMatchObject({
        expectedTotal: 14000,
        total: 15000,
      });
      expect(await stockOf(p.variantId)).toBe(5);
      expect(await orders().countDocuments()).toBe(0);
    });

    it('a cart line that is not ok is 409 CART_NOT_READY with the notices', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ stock: 2 });
      await shop.addToCart(s.token, p.variantId, 2);
      await t
        .http()
        .post(`/products/variants/${p.variantId}/inventory/adjust`)
        .set(shop.admin())
        .send({ quantity: -2 })
        .expect(201);
      const res = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 25000 })
        .expect(409);
      expect(res.body.code).toBe('CART_NOT_READY');
      expect(res.body.data.notices[0].code).toBe('OUT_OF_STOCK');
    });

    it('stock taken by someone else after the cart check: 409 OUT_OF_STOCK and a full rollback', async () => {
      const s = await shop.shopper();
      const a = await shop.product({ stock: 10 });
      const b = await shop.product({ stock: 1 });
      await shop.addToCart(s.token, a.variantId, 3);
      await shop.addToCart(s.token, b.variantId, 1);
      const expectedTotal = await shop.shownTotal(s.token);

      // Between "cart looks fine" and our transaction, another buyer takes B.
      const cartService = t.app.get(CartService);
      const original = cartService.getCheckoutCart.bind(cartService);
      jest
        .spyOn(cartService, 'getCheckoutCart')
        .mockImplementationOnce(async (userId: string) => {
          const result = await original(userId);
          await variants().updateOne({ _id: b.variantId }, { stock: 0 });
          return result;
        });

      const res = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal })
        .expect(409);
      expect(res.body.code).toBe('OUT_OF_STOCK');
      expect(res.body.data.variantId).toBe(b.variantId);

      // A's stock was taken inside the transaction, then rolled back.
      expect(await stockOf(a.variantId)).toBe(10);
      expect(await movements().countDocuments({ type: 'sale' })).toBe(0);
      expect(await orders().countDocuments()).toBe(0);
      const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
      expect(cart.body.data.items).toHaveLength(2);
    });

    it('a crash while creating the order rolls back the stock and keeps the cart', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ stock: 10 });
      await shop.addToCart(s.token, p.variantId, 2);
      const expectedTotal = await shop.shownTotal(s.token);

      jest
        .spyOn(orders() as Model<unknown>, 'create')
        .mockRejectedValueOnce(new Error('simulated crash'));
      await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal })
        .expect(500);

      expect(await stockOf(p.variantId)).toBe(10);
      expect(await movements().countDocuments({ type: 'sale' })).toBe(0);
      const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
      expect(cart.body.data.items).toHaveLength(1);
    });
  });

  describe('idempotency keys', () => {
    it('the same key twice returns the SAME order (201 then 200) and takes stock once', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ stock: 10 });
      await shop.addToCart(s.token, p.variantId, 2);
      const body = {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      };
      const key = 'checkout-attempt-1';

      const first = await shop.checkout(s.token, body, key).expect(201);
      const retry = await shop.checkout(s.token, body, key).expect(200);

      expect(retry.body.data.orderNumber).toBe(first.body.data.orderNumber);
      expect(await orders().countDocuments()).toBe(1);
      expect(await stockOf(p.variantId)).toBe(8);
    });

    it('5 parallel requests with one key => one order, stock taken once', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ stock: 10 });
      await shop.addToCart(s.token, p.variantId, 2);
      const body = {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      };

      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          shop.checkout(s.token, body, 'double-tap-key'),
        ),
      );
      const numbers = new Set(
        results
          .filter((r) => r.status === 200 || r.status === 201)
          .map((r) => r.body.data.orderNumber),
      );
      expect(numbers.size).toBe(1);
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(await orders().countDocuments()).toBe(1);
      expect(await stockOf(p.variantId)).toBe(8);
    });

    it('the same key with a DIFFERENT request is 422 IDEMPOTENCY_KEY_REUSED', async () => {
      const s = await shop.shopper();
      const second = await t
        .http()
        .post('/addresses')
        .set(bearer(s.token))
        .send({
          fullName: 'Other',
          phone: '01112345678',
          governorate: 'giza',
          city: 'Dokki',
          street: 'X',
        })
        .expect(201);
      const p = await shop.product({ stock: 10 });
      await shop.addToCart(s.token, p.variantId, 1);
      const expectedTotal = await shop.shownTotal(s.token);

      await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal }, 'key-1')
        .expect(201);
      const res = await shop
        .checkout(
          s.token,
          { addressId: second.body.data.id, expectedTotal },
          'key-1',
        )
        .expect(422);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('keys are per user: another user can use the same key', async () => {
      const a = await shop.shopper();
      const b = await shop.shopper();
      const p = await shop.product({ stock: 10 });
      for (const s of [a, b]) {
        await shop.addToCart(s.token, p.variantId, 1);
        await shop
          .checkout(
            s.token,
            {
              addressId: s.addressId,
              expectedTotal: await shop.shownTotal(s.token),
            },
            'shared-key',
          )
          .expect(201);
      }
      expect(await orders().countDocuments()).toBe(2);
    });
  });

  it('order numbers are unique and sequential', async () => {
    const s = await shop.shopper();
    const p = await shop.product({ stock: 10 });
    const numbers: string[] = [];
    for (let i = 0; i < 3; i++) {
      await shop.addToCart(s.token, p.variantId, 1);
      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: await shop.shownTotal(s.token),
        })
        .expect(201);
      numbers.push(res.body.data.orderNumber);
    }
    const seq = numbers.map((n) => Number(n.split('-')[2]));
    expect(seq[1]).toBe(seq[0] + 1);
    expect(seq[2]).toBe(seq[1] + 1);
  });
});
