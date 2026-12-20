import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

/** MongoDB operators an attacker sends where a plain value was expected. */
const OPERATORS: Record<string, unknown>[] = [
  { $ne: null },
  { $gt: '' },
  { $regex: '.*' },
];

/**
 * Phase 8, Step 5.1: NoSQL injection. Every field that can reach a query gets
 * every operator: the answer must be 400, never 200 with data, never 500.
 */
describe('NoSQL injection (e2e)', () => {
  let t: TestContext;
  const h = () => shopHelpers(t);
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    shop = h();
    await shop.init();
  });

  /** Sends `body` with `field` replaced by each operator; all must be 400. */
  async function attackEveryField(
    send: (body: Record<string, unknown>) => Promise<{
      status: number;
      body: { code?: string };
    }>,
    valid: Record<string, unknown>,
  ) {
    const answers: string[] = [];
    for (const field of Object.keys(valid)) {
      for (const operator of OPERATORS) {
        const res = await send({ ...valid, [field]: operator });
        answers.push(`${field} ${JSON.stringify(operator)} -> ${res.status}`);
        expect({ field, operator, status: res.status }).toEqual({
          field,
          operator,
          status: 400,
        });
      }
    }
    return answers;
  }

  it('login: { "email": { "$ne": null } } does NOT log in as the first user', async () => {
    const s = await registerShopper(t);
    await attackEveryField((body) => t.http().post('/auth/login').send(body), {
      email: s.email,
      password: 'User12345',
    });
  });

  it('forgot / reset password, verify email, refresh', async () => {
    await attackEveryField(
      (body) => t.http().post('/auth/forgot-password').send(body),
      { email: 'a@test.com' },
    );
    await attackEveryField(
      (body) => t.http().post('/auth/reset-password').send(body),
      { token: 'x'.repeat(43), newPassword: 'blue horse battery' },
    );
    await attackEveryField(
      (body) => t.http().post('/auth/verify-email').send(body),
      { token: 'x'.repeat(43) },
    );
    await attackEveryField(
      (body) => t.http().post('/auth/refresh').send(body),
      { refreshToken: 'x'.repeat(43) },
    );
  });

  it('cart and checkout', async () => {
    const { variantId } = await shop.product();
    const s = await shop.shopper();
    await attackEveryField(
      (body) => t.http().post('/cart/items').set(bearer(s.token)).send(body),
      { variantId, quantity: 1 },
    );
    await shop.addToCart(s.token, variantId);
    await attackEveryField(
      (body) =>
        t
          .http()
          .post('/checkout')
          .set(bearer(s.token))
          .set('Idempotency-Key', crypto.randomUUID())
          .send(body),
      { addressId: s.addressId, paymentMethod: 'cod', expectedTotal: 15000 },
    );
  });

  it('admin: a user update and a variant', async () => {
    const s = await registerShopper(t);
    await attackEveryField(
      (body) =>
        t.http().patch(`/users/${s.userId}`).set(shop.admin()).send(body),
      { name: 'New Name', email: 'new@test.com' },
    );
    const { productId, variantId } = await shop.product();
    await attackEveryField(
      (body) =>
        t
          .http()
          .patch(`/products/${productId}/variants/${variantId}`)
          .set(shop.admin())
          .send(body),
      { price: 12000, sku: 'SKU-1', options: { color: 'red' } },
    );
  });

  it('variant options must be text: { "color": { "$ne": 1 } } or { "color": 5 } is a 400, not a crash', async () => {
    const { productId, variantId } = await shop.product();
    for (const options of [
      { color: { $ne: 1 } },
      { color: 5 },
      { $where: 'x' },
    ]) {
      const res = await t
        .http()
        .patch(`/products/${productId}/variants/${variantId}`)
        .set(shop.admin())
        .send({ options });
      expect({ options, status: res.status }).toEqual({ options, status: 400 });
    }
  });

  describe('query strings can not carry operators', () => {
    it('?status[$ne]=published does not show drafts in the shop', async () => {
      await shop.product({ name: 'Visible' });
      const draft = await t
        .http()
        .post('/products')
        .set(shop.admin())
        .send({
          name: 'Secret Draft',
          category: (await t.getModel<any>('Category').findOne().lean())._id,
          status: 'draft',
          price: 10000,
          stock: 5,
        })
        .expect(201);
      expect(draft.body.data.status).toBe('draft');

      const res = await t
        .http()
        .get('/store/products?status[$ne]=published&search[$regex]=.*')
        .expect(200);
      const names = (res.body.data as { name: string }[]).map((p) => p.name);
      expect(names).toEqual(['Visible']);
    });

    it('brackets stay text: Express 5\'s "simple" parser never builds { "$ne": ... } from a URL', async () => {
      // If someone switches to the "extended" parser, ?email[$ne]=x becomes
      // an object again. RejectOperatorsPipe would still refuse it, but the
      // change should be on purpose, so it fails here first.
      const express = t.app.getHttpAdapter().getInstance() as {
        get(name: string): unknown;
      };
      expect(express.get('query parser')).toBe('simple');

      // "email[$ne]" is just an unknown key, dropped by the whitelist.
      const res = await t
        .http()
        .get('/admin/orders?email[$ne]=x&orderNumber[$regex]=.*')
        .set(shop.admin())
        .expect(200);
      expect(res.body.data).toEqual([]);
    });
  });

  describe('the second guard: no "$" keys anywhere in a body', () => {
    it('refuses them with 400 OPERATOR_NOT_ALLOWED, even deep inside', async () => {
      const s = await shop.shopper();
      const res = await t
        .http()
        .post('/addresses')
        .set(bearer(s.token))
        .send({
          fullName: 'A',
          extra: { nested: [{ $where: 'sleep(1000)' }] },
        });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('OPERATOR_NOT_ALLOWED');
    });

    it('a "$" inside a VALUE is fine (a price note, a password)', async () => {
      const s = await registerShopper(t);
      await t
        .http()
        .patch(`/users/${s.userId}`)
        .set(shop.admin())
        .send({ name: 'Cost $5 store', password: 'my $ecret pa$$word' })
        .expect(200);
    });
  });
});
