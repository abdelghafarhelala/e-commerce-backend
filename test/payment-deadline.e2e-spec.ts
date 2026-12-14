import { PaymentJobsService } from '../src/orders/payment-jobs.service';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** Phase 4, Step 6: unpaid orders give their stock back; late payments have a rule. */
describe('Payment deadline and late payments (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let pay: ReturnType<typeof paymentHelpers>;
  let jobs: PaymentJobsService;

  beforeAll(async () => {
    t = await createTestApp();
    jobs = t.app.get(PaymentJobsService);
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    pay = paymentHelpers(t, shop);
    pay.provider.refunds.clear();
  });
  afterAll(() => t.close());

  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);
  const stockOf = async (id: string) =>
    (await t.getModel<any>('ProductVariant').findById(id).lean())?.stock;
  const movementTypes = async (orderNumber: string) =>
    (
      await t
        .getModel<any>('InventoryMovement')
        .find({ refId: orderNumber })
        .sort({ createdAt: 1, _id: 1 })
        .lean()
    ).map((m: any) => m.type);

  describe('the release job', () => {
    it('leaves orders alone before their deadline', async () => {
      const { order } = await pay.cardOrder();
      expect(await jobs.releaseExpired(new Date())).toBe(0);
      expect((await pay.order(order.orderNumber)).status).toBe(
        'awaiting_payment',
      );
    });

    it('after the deadline: cancelled by the system, stock released, attempts expired', async () => {
      const { order, p, providerRef } = await pay.cardOrder({
        stock: 10,
        quantity: 2,
      });
      expect(await stockOf(p.variantId)).toBe(8);

      expect(await jobs.releaseExpired(inMinutes(16))).toBe(1);

      const released = await pay.order(order.orderNumber);
      expect(released.status).toBe('cancelled');
      expect(released.paymentStatus).toBe('unpaid');
      expect(released.statusHistory.at(-1)).toMatchObject({
        from: 'awaiting_payment',
        to: 'cancelled',
        byRole: 'system',
        by: null,
        reason: 'payment deadline passed',
      });
      expect(await stockOf(p.variantId)).toBe(10);
      expect(await movementTypes(order.orderNumber)).toEqual([
        'reservation',
        'release',
      ]);
      expect((await pay.payment(providerRef)).status).toBe('expired');

      // Running again does nothing (already released).
      expect(await jobs.releaseExpired(inMinutes(17))).toBe(0);
      expect(await stockOf(p.variantId)).toBe(10);
    });

    it('never releases a paid order', async () => {
      const { order, providerRef } = await pay.cardOrder();
      await pay
        .deliver({ providerRef, status: 'succeeded', amount: order.total })
        .expect(200);
      expect(await jobs.releaseExpired(inMinutes(60))).toBe(0);
      expect((await pay.order(order.orderNumber)).status).toBe('pending');
    });
  });

  describe('late payment (money arrives after the release)', () => {
    it('stock still there: re-reserved and the order is revived as paid', async () => {
      const { order, p, providerRef } = await pay.cardOrder({
        stock: 10,
        quantity: 2,
      });
      await jobs.releaseExpired(inMinutes(16));

      const res = await pay
        .deliver({ providerRef, status: 'succeeded', amount: order.total })
        .expect(200);
      expect(res.body.data.result).toBe('processed');

      const revived = await pay.order(order.orderNumber);
      expect(revived).toMatchObject({
        status: 'pending',
        paymentStatus: 'paid',
      });
      expect(revived.statusHistory.at(-1)).toMatchObject({
        from: 'cancelled',
        to: 'pending',
        reason: 'late payment: stock re-reserved',
      });
      expect(await stockOf(p.variantId)).toBe(8);
      expect(await movementTypes(order.orderNumber)).toEqual([
        'reservation',
        'release',
        'reservation',
      ]);
      expect((await pay.outbox()).map((o: any) => o.type)).toEqual([
        'order.paid',
      ]);
      expect(pay.provider.refunds.size).toBe(0);
    });

    it('stock gone: automatic full refund, order stays cancelled', async () => {
      const { order, p, providerRef } = await pay.cardOrder({
        stock: 2,
        quantity: 2,
      });
      await jobs.releaseExpired(inMinutes(16));

      // Someone else buys the last 2 units.
      const other = await shop.shopper();
      await shop.addToCart(other.token, p.variantId, 2);
      await shop
        .checkout(other.token, {
          addressId: other.addressId,
          expectedTotal: await shop.shownTotal(other.token),
        })
        .expect(201);
      expect(await stockOf(p.variantId)).toBe(0);

      const res = await pay
        .deliver({ providerRef, status: 'succeeded', amount: order.total })
        .expect(200);
      expect(res.body.data.result).toBe('processed');

      const late = await pay.order(order.orderNumber);
      expect(late).toMatchObject({
        status: 'cancelled',
        paymentStatus: 'refund_pending',
      });
      expect(await stockOf(p.variantId)).toBe(0); // nothing taken, nothing oversold
      expect(
        pay.provider.refunds.get(`refund:${order.orderNumber}`),
      ).toMatchObject({
        amount: order.total,
      });
      expect((await pay.outbox()).map((o: any) => o.type)).toEqual([
        'order.late_payment_refunded',
      ]);
    });

    it('the customer cancelled on purpose, then paid: refund, never revive', async () => {
      const { s, order, providerRef } = await pay.cardOrder();
      await t
        .http()
        .post(`/orders/${order.orderNumber}/cancel`)
        .set(bearer(s.token))
        .send({})
        .expect(200);
      await pay
        .deliver({ providerRef, status: 'succeeded', amount: order.total })
        .expect(200);

      const after = await pay.order(order.orderNumber);
      expect(after).toMatchObject({
        status: 'cancelled',
        paymentStatus: 'refund_pending',
      });
      expect(pay.provider.refunds.has(`refund:${order.orderNumber}`)).toBe(
        true,
      );
    });

    it('provider down during the refund: still 200 to the webhook, stays refund_pending', async () => {
      const { order, providerRef } = await pay.cardOrder();
      await jobs.releaseExpired(inMinutes(16));
      await t.getModel<any>('ProductVariant').updateMany({}, { stock: 0 });

      pay.provider.failNextRefund();
      await pay
        .deliver({ providerRef, status: 'succeeded', amount: order.total })
        .expect(200);
      expect((await pay.order(order.orderNumber)).paymentStatus).toBe(
        'refund_pending',
      );
      expect(pay.provider.refunds.size).toBe(0);
    });
  });
});
