import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * Phase 8, Step 6.2: the ownership matrix. Shopper B tries to read, change
 * and delete everything shopper A owns. Every answer is 404, never 403:
 * "it exists but isn't yours" would itself tell B that it exists. And A's
 * things are unchanged afterwards.
 */
describe('Ownership matrix (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  let a: Awaited<ReturnType<ReturnType<typeof shopHelpers>['shopper']>>;
  let b: typeof a;
  let orderNumber: string;
  let variantId: string;
  let childId: string;

  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    ({ variantId } = await shop.product({ price: 10000 }));
    a = await shop.shopper();
    b = await shop.shopper();
    await shop.addToCart(a.token, variantId);
    const order = await shop
      .checkout(a.token, { addressId: a.addressId, expectedTotal: 15000 })
      .expect(201);
    orderNumber = order.body.data.orderNumber as string;
    const child = await t
      .http()
      .post('/children')
      .set(bearer(a.token))
      .send({ name: 'Yassin', birthday: '2026-04-20', heightCm: 71 })
      .expect(201);
    childId = child.body.data.id as string;
    await shop.addToCart(a.token, variantId, 2); // a cart that isn't empty
  });

  const asB = () => bearer(b.token);

  it("B gets 404 on every route that names A's address or order", async () => {
    const id = a.addressId;
    const attempts = {
      'PATCH address': t
        .http()
        .patch(`/addresses/${id}`)
        .set(asB())
        .send({ city: 'Hacked' }),
      'DELETE address': t.http().delete(`/addresses/${id}`).set(asB()),
      'make address default': t
        .http()
        .post(`/addresses/${id}/default`)
        .set(asB()),
      'PATCH child': t
        .http()
        .patch(`/children/${childId}`)
        .set(asB())
        .send({ name: 'Hacked' }),
      'measure child': t
        .http()
        .put(`/children/${childId}/heights/today`)
        .set(asB())
        .send({ cm: 90 }),
      'DELETE height': t
        .http()
        .delete(`/children/${childId}/heights/2026-12-27`)
        .set(asB()),
      'DELETE child': t.http().delete(`/children/${childId}`).set(asB()),
      'GET order': t.http().get(`/orders/${orderNumber}`).set(asB()),
      'cancel order': t
        .http()
        .post(`/orders/${orderNumber}/cancel`)
        .set(asB())
        .send({}),
      'GET returns': t.http().get(`/orders/${orderNumber}/returns`).set(asB()),
      'ask for a return': t
        .http()
        .post(`/orders/${orderNumber}/returns`)
        .set(asB())
        .send({
          variantId: id,
          quantity: 1,
          kind: 'refund',
          reason: 'broken',
        }),
      'cancel a return': t
        .http()
        .post(`/orders/${orderNumber}/returns/RET-2026-000001/cancel`)
        .set(asB()),
      'pay order': t
        .http()
        .post(`/orders/${orderNumber}/pay`)
        .set(asB())
        .set('Idempotency-Key', crypto.randomUUID()),
      // B's checkout can't use A's address either.
      'checkout with address': t
        .http()
        .post('/checkout')
        .set(asB())
        .set('Idempotency-Key', crypto.randomUUID())
        .send({ addressId: id, paymentMethod: 'cod', expectedTotal: 15000 }),
    };
    const statuses: Record<string, number> = {};
    for (const [name, attempt] of Object.entries(attempts)) {
      statuses[name] = (await attempt).status;
    }
    expect(statuses).toEqual(
      Object.fromEntries(Object.keys(attempts).map((name) => [name, 404])),
    );
  });

  it("B's lists never contain A's things", async () => {
    const addresses = await t.http().get('/addresses').set(asB()).expect(200);
    expect(addresses.body.data.map((x: { id: string }) => x.id)).not.toContain(
      a.addressId,
    );

    const children = await t.http().get('/children').set(asB()).expect(200);
    expect(children.body.data).toEqual([]);

    const orders = await t.http().get('/orders').set(asB()).expect(200);
    expect(orders.body.data).toEqual([]);

    const cart = await t.http().get('/cart').set(asB()).expect(200);
    expect(cart.body.data.items).toEqual([]);

    const sessions = await t
      .http()
      .get('/auth/sessions')
      .set(asB())
      .expect(200);
    const mine = await t
      .http()
      .get('/auth/sessions')
      .set(bearer(a.token))
      .expect(200);
    const ids = (r: typeof mine) =>
      r.body.data.map((s: { id: string }) => s.id);
    expect(
      ids(sessions).filter((id: string) => ids(mine).includes(id)),
    ).toEqual([]);
  });

  it("an admin using the CUSTOMER routes is a customer too: 404 on A's order", async () => {
    await t.http().get(`/orders/${orderNumber}`).set(shop.admin()).expect(404);
    await t
      .http()
      .post(`/orders/${orderNumber}/cancel`)
      .set(shop.admin())
      .send({})
      .expect(404);
    // (The admin routes are for that: /admin/orders/:orderNumber.)
    await t
      .http()
      .get(`/admin/orders/${orderNumber}`)
      .set(shop.admin())
      .expect(200);
  });

  it("after all of B's attempts, A's things are unchanged", async () => {
    await t
      .http()
      .patch(`/addresses/${a.addressId}`)
      .set(asB())
      .send({ city: 'Hacked' });
    await t.http().delete(`/addresses/${a.addressId}`).set(asB());
    await t.http().post(`/orders/${orderNumber}/cancel`).set(asB()).send({});

    const address = await t
      .http()
      .get('/addresses')
      .set(bearer(a.token))
      .expect(200);
    expect(address.body.data).toHaveLength(1);
    expect(address.body.data[0].city).not.toBe('Hacked');

    const order = await t
      .http()
      .get(`/orders/${orderNumber}`)
      .set(bearer(a.token))
      .expect(200);
    expect(order.body.data.status).toBe('pending');

    const cart = await t.http().get('/cart').set(bearer(a.token)).expect(200);
    expect(cart.body.data.items).toHaveLength(1);
  });
});
