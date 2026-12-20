import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * Phase 8, Step 9 (OWASP API6, sensitive business flows), decision 8.
 * A cash-on-delivery order reserves stock at once and costs nothing to
 * place. Without a limit, one account could make the shop look sold out.
 */
describe('Checkout limits (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  let s: Awaited<ReturnType<ReturnType<typeof shopHelpers>['shopper']>>;
  let variantId: string;
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    ({ variantId } = await shop.product({ price: 10000, stock: 1000 }));
    s = await shop.shopper();
  });

  /** Adds one item, checks out, and expects `status`. */
  async function place(paymentMethod: 'cod' | 'card', status: number) {
    await shop.addToCart(s.token, variantId);
    return shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: 15000,
        paymentMethod,
      })
      .expect(status);
  }

  describe('at most 3 open cash-on-delivery orders per account', () => {
    it('the 4th is refused with 409 TOO_MANY_OPEN_ORDERS, and reserves nothing', async () => {
      for (let i = 0; i < 3; i++) await place('cod', 201);
      const stockBefore = (
        await t.getModel<any>('ProductVariant').findById(variantId).lean()
      ).stock;
      const res = await place('cod', 409);
      expect(res.body).toMatchObject({
        code: 'TOO_MANY_OPEN_ORDERS',
        data: { open: 3, max: 3 },
      });
      const stockAfter = (
        await t.getModel<any>('ProductVariant').findById(variantId).lean()
      ).stock;
      expect(stockAfter).toBe(stockBefore);
      // The cart is kept: the shopper can try again later.
      const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
      expect(cart.body.data.items).toHaveLength(1);
    });

    it('a cancelled or delivered order frees a place', async () => {
      const numbers: string[] = [];
      for (let i = 0; i < 3; i++) {
        numbers.push((await place('cod', 201)).body.data.orderNumber);
      }
      await t
        .http()
        .post(`/orders/${numbers[0]}/cancel`)
        .set(bearer(s.token))
        .send({})
        .expect(200);
      await t
        .getModel<any>('Order')
        .updateOne({ orderNumber: numbers[1] }, { status: 'delivered' });
      await place('cod', 201);
      await place('cod', 201);
      await place('cod', 409);
    });

    it('card orders are not counted (unpaid ones give their stock back by themselves)', async () => {
      for (let i = 0; i < 3; i++) await place('cod', 201);
      await place('card', 201);
    });

    it('other accounts are not affected', async () => {
      for (let i = 0; i < 3; i++) await place('cod', 201);
      const other = await shop.shopper();
      await shop.addToCart(other.token, variantId);
      await shop
        .checkout(other.token, {
          addressId: other.addressId,
          expectedTotal: 15000,
        })
        .expect(201);
    });
  });

  describe('at most 10 checkouts per hour per account', () => {
    it('the 11th gets 429 with Retry-After; a replay of an old one still works', async () => {
      const firstKey = crypto.randomUUID();
      await shop.addToCart(s.token, variantId);
      await shop
        .checkout(
          s.token,
          {
            addressId: s.addressId,
            expectedTotal: 15000,
            paymentMethod: 'card',
          },
          firstKey,
        )
        .expect(201);
      for (let i = 0; i < 9; i++) await place('card', 201);
      const res = await place('card', 429);
      expect(res.body.code).toBe('TOO_MANY_REQUESTS');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(3000);
      // Same Idempotency-Key = "what happened to my order?", not a new one.
      await t
        .http()
        .post('/checkout')
        .set(bearer(s.token))
        .set('Idempotency-Key', firstKey)
        .send({
          addressId: s.addressId,
          expectedTotal: 15000,
          paymentMethod: 'card',
        })
        .expect(200);
    });

    it('failed checkouts are not counted (a changed total, an empty cart)', async () => {
      await shop.addToCart(s.token, variantId);
      for (let i = 0; i < 12; i++) {
        await shop
          .checkout(s.token, {
            addressId: s.addressId,
            expectedTotal: 1,
            paymentMethod: 'card',
          })
          .expect(409);
      }
      await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 15000,
          paymentMethod: 'card',
        })
        .expect(201);
    });
  });
});
