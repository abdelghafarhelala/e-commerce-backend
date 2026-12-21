import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';

/**
 * Phase 11, Step 3: /v1/... for the Flutter app, the old addresses kept
 * for a while (marked "going away"), and the addresses that others have
 * written down never move. `rawHttp()` calls a path exactly as written.
 */
describe('API versions (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    await shop.product();
  });
  afterAll(() => t.close());

  it('/v1/... works, with no "going away" header', async () => {
    const res = await t.rawHttp().get('/v1/store/products').expect(200);
    expect(res.body.data.length).toBe(1);
    expect(res.headers.deprecation).toBeUndefined();
  });

  it("today's address still works, with the same answer, marked Deprecation: true", async () => {
    const v1 = await t.rawHttp().get('/v1/store/products').expect(200);
    const old = await t.rawHttp().get('/store/products').expect(200);
    expect(old.body).toEqual(v1.body);
    expect(old.headers.deprecation).toBe('true');
  });

  it('a logged-in call works on both addresses (the guards see the same route)', async () => {
    const s = await shop.shopper();
    const auth = { Authorization: `Bearer ${s.token}` };
    await t.rawHttp().get('/v1/cart').set(auth).expect(200);
    await t.rawHttp().get('/cart').set(auth).expect(200);
    await t
      .rawHttp()
      .get('/v1/cart')
      .expect((res) => {
        // No token: a guest cart (the cart allows guests), never a 500.
        expect(res.status).toBeLessThan(500);
      });
  });

  it('a version that does not exist is a 404', async () => {
    await t.rawHttp().get('/v2/store/products').expect(404);
  });

  it('health checks never move: no /v1, no "going away" header', async () => {
    const res = await t.rawHttp().get('/health/live').expect(200);
    expect(res.headers.deprecation).toBeUndefined();
    await t.rawHttp().get('/v1/health/live').expect(404);
  });

  it('the payment webhook keeps its address (saved in the provider dashboards)', async () => {
    const pay = paymentHelpers(t, shop);
    const { order, providerRef } = await pay.cardOrder();
    const res = await pay
      .deliver({ providerRef, status: 'succeeded', amount: order.total })
      .expect(200);
    expect(res.headers.deprecation).toBeUndefined();
    expect((await pay.order(order.orderNumber)).paymentStatus).toBe('paid');

    const { rawBody, headers } = pay.provider.webhook({
      providerRef,
      status: 'succeeded',
      amount: order.total,
    });
    await t
      .rawHttp()
      .post('/v1/payments/webhooks/fake')
      .set(headers)
      .send(rawBody.toString())
      .expect(404);
  });
});
