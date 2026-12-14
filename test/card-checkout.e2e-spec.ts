import { Types } from 'mongoose';
import { PAYMENT_PROVIDER } from '../src/payments/payment-provider';
import { FakePaymentProvider } from '../src/payments/providers/fake.provider';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** Phase 4, Step 3: card checkout reserves stock, THEN starts a payment. */
describe('Card checkout (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let provider: FakePaymentProvider;

  beforeAll(async () => {
    t = await createTestApp();
    provider = t.app.get(PAYMENT_PROVIDER);
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
  });
  afterAll(() => t.close());

  const stockOf = async (id: string) =>
    (await t.getModel<any>('ProductVariant').findById(id).lean())?.stock;
  const payments = () => t.getModel<any>('Payment');

  /** A shopper with 2 units of a 100 EGP product in the cart. */
  async function ready(stock = 10) {
    const s = await shop.shopper();
    const p = await shop.product({ price: 10000, stock });
    await shop.addToCart(s.token, p.variantId, 2);
    const expectedTotal = await shop.shownTotal(s.token);
    return {
      s,
      p,
      body: { addressId: s.addressId, expectedTotal, paymentMethod: 'card' },
    };
  }

  const pay = (token: string, orderNumber: string, key: string | null) => {
    const req = t.http().post(`/orders/${orderNumber}/pay`).set(bearer(token));
    if (key) {
      req.set('Idempotency-Key', key);
    }
    return req.send();
  };

  it('reserves stock, waits for payment with a deadline, and returns the checkout URL', async () => {
    const { s, p, body } = await ready();
    const before = Date.now();
    const res = await shop.checkout(s.token, body).expect(201);
    const order = res.body.data;

    expect(order.status).toBe('awaiting_payment');
    expect(order.paymentMethod).toBe('card');
    expect(order.paymentStatus).toBe('unpaid');
    const deadline = new Date(order.paymentDeadline).getTime();
    expect(deadline).toBeGreaterThanOrEqual(before + 15 * 60_000 - 1000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 15 * 60_000 + 1000);

    expect(order.payment).toMatchObject({
      status: 'created',
      amount: order.total,
      currency: 'EGP',
    });
    expect(order.payment.checkoutUrl).toMatch(/fake-checkout\/fake_/);
    expect(order.notices).toEqual([]);

    // Stock is TAKEN (nobody else can buy it), recorded as a reservation.
    expect(await stockOf(p.variantId)).toBe(8);
    const moves = await t
      .getModel<any>('InventoryMovement')
      .find({ refId: order.orderNumber })
      .lean();
    expect(moves.map((m: any) => m.type)).toEqual(['reservation']);

    // One payment attempt, for exactly the order total.
    const rows = await payments().find().lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orderNumber: order.orderNumber,
      amount: order.total,
      status: 'created',
    });
    // The cart is empty.
    const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
    expect(cart.body.data.items).toHaveLength(0);
  });

  it('cash on delivery is unchanged: pending, no payment', async () => {
    const { s, body } = await ready();
    const res = await shop
      .checkout(s.token, { ...body, paymentMethod: 'cod' })
      .expect(201);
    expect(res.body.data.status).toBe('pending');
    expect(res.body.data.payment).toBeNull();
    expect(res.body.data.paymentDeadline).toBeNull();
    expect(await payments().countDocuments()).toBe(0);
  });

  it('a replayed checkout returns the SAME payment (no second provider session)', async () => {
    const { s, body } = await ready();
    const key = new Types.ObjectId().toString();
    const first = await shop.checkout(s.token, body, key).expect(201);
    const created = provider.createdCount;
    const again = await shop.checkout(s.token, body, key).expect(200);
    expect(again.body.data.payment.id).toBe(first.body.data.payment.id);
    expect(provider.createdCount).toBe(created);
  });

  it('provider down: the order still exists, payment is null, and /pay retries it', async () => {
    const { s, p, body } = await ready();
    provider.failNextCreate();
    const res = await shop.checkout(s.token, body).expect(201);
    const order = res.body.data;
    expect(order.status).toBe('awaiting_payment');
    expect(order.payment).toBeNull();
    expect(order.notices).toEqual([{ code: 'PAYMENT_NOT_STARTED' }]);
    expect(await stockOf(p.variantId)).toBe(8); // still reserved

    const key = new Types.ObjectId().toString();
    const retry = await pay(s.token, order.orderNumber, key).expect(201);
    expect(retry.body.data.payment.status).toBe('created');
    // Same key again: the same attempt, 200, no new provider session.
    const created = provider.createdCount;
    const replay = await pay(s.token, order.orderNumber, key).expect(200);
    expect(replay.body.data.payment.id).toBe(retry.body.data.payment.id);
    expect(provider.createdCount).toBe(created);
  });

  it('/pay: 400 without a key, 404 for someone else, 409 when not awaiting payment', async () => {
    const { s, body } = await ready();
    const card = (await shop.checkout(s.token, body).expect(201)).body.data;
    await pay(s.token, card.orderNumber, null).expect(400);

    const other = await shop.shopper();
    await pay(other.token, card.orderNumber, 'k1').expect(404);

    const p2 = await shop.product();
    await shop.addToCart(s.token, p2.variantId);
    const cod = (
      await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: await shop.shownTotal(s.token),
        })
        .expect(201)
    ).body.data;
    const res = await pay(s.token, cod.orderNumber, 'k2').expect(409);
    expect(res.body.code).toBe('ORDER_NOT_PAYABLE');
  });

  it('/pay after the deadline is refused', async () => {
    const { s, body } = await ready();
    const order = (await shop.checkout(s.token, body).expect(201)).body.data;
    await t
      .getModel<any>('Order')
      .updateOne(
        { orderNumber: order.orderNumber },
        { paymentDeadline: new Date(Date.now() - 1000) },
      );
    const res = await pay(s.token, order.orderNumber, 'k').expect(409);
    expect(res.body.code).toBe('ORDER_NOT_PAYABLE');
  });

  it('an admin cannot mark an unpaid order as pending: only a payment can', async () => {
    const { s, body } = await ready();
    const order = (await shop.checkout(s.token, body).expect(201)).body.data;
    const res = await t
      .http()
      .patch(`/admin/orders/${order.orderNumber}/status`)
      .set(shop.admin())
      .send({ status: 'pending' })
      .expect(409);
    expect(res.body.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('the customer cancels before paying: stock released, open payments expired', async () => {
    const { s, p, body } = await ready();
    const order = (await shop.checkout(s.token, body).expect(201)).body.data;
    await t
      .http()
      .post(`/orders/${order.orderNumber}/cancel`)
      .set(bearer(s.token))
      .send({ reason: 'changed my mind' })
      .expect(200);
    expect(await stockOf(p.variantId)).toBe(10);
    const moves = await t
      .getModel<any>('InventoryMovement')
      .find({ refId: order.orderNumber })
      .sort({ createdAt: 1 })
      .lean();
    expect(moves.map((m: any) => m.type)).toEqual(['reservation', 'release']);
    expect((await payments().findOne().lean()).status).toBe('expired');
  });
});
