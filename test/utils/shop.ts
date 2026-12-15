import { Types } from 'mongoose';
import { TestContext } from './test-app';
import { bearer, registerShopper, validAddress } from './users';

/** Admin helpers + a ready-to-checkout shopper, shared by Phase 3 tests. */
export function shopHelpers(t: TestContext) {
  let adminToken = '';
  let categoryId = '';

  return {
    async init() {
      adminToken = await t.loginAsAdmin();
      categoryId = await t.createCategory(adminToken);
    },
    admin: () => bearer(adminToken),

    async product(
      opts: {
        price?: number;
        stock?: number;
        name?: string;
        brand?: string;
      } = {},
    ) {
      const res = await t
        .http()
        .post('/products')
        .set(bearer(adminToken))
        .send({
          name: opts.name ?? `Item ${new Types.ObjectId().toString()}`,
          category: categoryId,
          status: 'published',
          price: opts.price ?? 10000,
          stock: opts.stock ?? 50,
          brand: opts.brand,
        })
        .expect(201);
      return {
        productId: res.body.data.id as string,
        variantId: res.body.data.variants[0].id as string,
      };
    },

    /** A registered shopper with one address. */
    async shopper() {
      const s = await registerShopper(t);
      const address = await t
        .http()
        .post('/addresses')
        .set(bearer(s.token))
        .send(validAddress())
        .expect(201);
      return { ...s, addressId: address.body.data.id as string };
    },

    addToCart(token: string, variantId: string, quantity = 1) {
      return t
        .http()
        .post('/cart/items')
        .set(bearer(token))
        .send({ variantId, quantity })
        .expect(201);
    },

    /** The total the app would show: GET /cart subtotal + shipping rule. */
    async shownTotal(token: string) {
      const cart = await t.http().get('/cart').set(bearer(token)).expect(200);
      const subtotal = cart.body.data.subtotal as number;
      const shipping = subtotal >= 100000 ? 0 : 5000;
      return subtotal + shipping;
    },

    checkout(
      token: string,
      body: Record<string, unknown>,
      key: string | null = new Types.ObjectId().toString(),
    ) {
      const req = t.http().post('/checkout').set(bearer(token));
      if (key) {
        req.set('Idempotency-Key', key);
      }
      return req.send({ paymentMethod: 'cod', ...body });
    },
  };
}
