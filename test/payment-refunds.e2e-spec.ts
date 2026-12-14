import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** Phase 4, Step 9: refunds. Requested by us, CONFIRMED by the provider. */
describe('Refunds (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let pay: ReturnType<typeof paymentHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    pay = paymentHelpers(t, shop);
    pay.provider.refunds.clear();
  });
  afterAll(() => t.close());

  const stockOf = async (id: string) =>
    (await t.getModel<any>('ProductVariant').findById(id).lean())?.stock;
  const refund = (orderNumber: string, headers = shop.admin()) =>
    t
      .http()
      .post(`/admin/orders/${orderNumber}/refund`)
      .set(headers)
      .send({ reason: 'customer request' });

  async function paidOrder() {
    const o = await pay.cardOrder({ stock: 10, quantity: 2 });
    await pay
      .deliver({
        providerRef: o.providerRef,
        status: 'succeeded',
        amount: o.order.total,
      })
      .expect(200);
    return o;
  }

  it('cancels, returns the stock, and asks the provider with an idempotency key', async () => {
    const { order, p, providerRef } = await paidOrder();
    const res = await refund(order.orderNumber).expect(200);
    expect(res.body.data).toMatchObject({
      status: 'cancelled',
      paymentStatus: 'refund_pending', // NOT refunded: the provider confirms that
    });
    expect(await stockOf(p.variantId)).toBe(10);

    const asked = pay.provider.refunds.get(`refund:${order.orderNumber}`);
    expect(asked).toMatchObject({
      amount: order.total,
      providerTransactionId: (await pay.payment(providerRef))
        .providerTransactionId,
    });
  });

  it('only admins can refund', async () => {
    const { s, order } = await paidOrder();
    await refund(order.orderNumber, bearer(s.token)).expect(403);
  });

  it('asked 3 times in parallel: ONE refund at the provider, stock returned once', async () => {
    const { order, p } = await paidOrder();
    const results = await Promise.all(
      [1, 2, 3].map(() => refund(order.orderNumber)),
    );
    expect(results.every((r) => [200, 409].includes(r.status))).toBe(true);
    expect(pay.provider.refunds.size).toBe(1);
    expect(await stockOf(p.variantId)).toBe(10);
    await refund(order.orderNumber).expect(200); // retry later: still fine
    expect(pay.provider.refunds.size).toBe(1);
  });

  it('the "refunded" webhook completes it', async () => {
    const { order, providerRef } = await paidOrder();
    await refund(order.orderNumber).expect(200);
    await pay
      .deliver({ providerRef, status: 'refunded', amount: order.total })
      .expect(200);
    expect((await pay.order(order.orderNumber)).paymentStatus).toBe('refunded');
    expect((await pay.payment(providerRef)).status).toBe('refunded');
    expect((await pay.outbox()).map((o: any) => o.type)).toEqual([
      'order.paid',
      'order.refunded',
    ]);
  });

  it('provider down: 502, stays refund_pending, and a retry works', async () => {
    const { order } = await paidOrder();
    pay.provider.failNextRefund();
    const res = await refund(order.orderNumber).expect(502);
    expect(res.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    expect((await pay.order(order.orderNumber)).paymentStatus).toBe(
      'refund_pending',
    );
    await refund(order.orderNumber).expect(200);
    expect(pay.provider.refunds.size).toBe(1);
  });

  it('refuses COD, unpaid and shipped orders', async () => {
    const unpaid = await pay.cardOrder();
    expect((await refund(unpaid.order.orderNumber).expect(409)).body.code).toBe(
      'ORDER_NOT_REFUNDABLE',
    );

    const s = await shop.shopper();
    const p = await shop.product();
    await shop.addToCart(s.token, p.variantId);
    const cod = await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);
    await refund(cod.body.data.orderNumber).expect(409);

    const { order } = await paidOrder();
    for (const status of ['confirmed', 'processing', 'shipped']) {
      await t
        .http()
        .patch(`/admin/orders/${order.orderNumber}/status`)
        .set(shop.admin())
        .send({ status })
        .expect(200);
    }
    expect((await refund(order.orderNumber).expect(409)).body.code).toBe(
      'ORDER_NOT_REFUNDABLE',
    );
    expect(pay.provider.refunds.size).toBe(0);
  });
});
