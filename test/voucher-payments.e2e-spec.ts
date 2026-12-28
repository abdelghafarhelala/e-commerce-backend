import { PaymentJobsService } from '../src/orders/payment-jobs.service';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { customerEmails, drainQueues, fakeEmails } from './utils/jobs';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Fawry: she gets a number on the payment page and pays it later, at a kiosk
 * or in an app. The order waits for her: until the number stops working, and
 * at most 24 hours after she ordered.
 */
describe('Paying later with a number (e2e)', () => {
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
    fakeEmails(t.app).reset();
  });
  afterAll(() => t.close());

  const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);
  const stockOf = async (id: string) =>
    (await t.getModel<any>('ProductVariant').findById(id).lean())?.stock;

  type Placed = Awaited<ReturnType<typeof pay.cardOrder>>;
  const give = (
    { order, providerRef }: Pick<Placed, 'order' | 'providerRef'>,
    expiresAt: Date | null,
    reference = '987654321',
  ) =>
    pay
      .deliver({
        providerRef,
        status: 'pending',
        amount: order.total,
        voucher: { reference, expiresAt },
      })
      .expect(200);

  describe('she gets a number', () => {
    it('the order shows it, waits as long as it works, and she gets it by email', async () => {
      const placed = await pay.cardOrder();
      const { s, order, providerRef } = placed;
      const until = inHours(5);
      await give(placed, until);

      const res = await t
        .http()
        .get(`/orders/${order.orderNumber}`)
        .set(bearer(s.token))
        .expect(200);
      expect(res.body.data).toMatchObject({
        status: 'awaiting_payment',
        paymentStatus: 'unpaid',
        voucher: { reference: '987654321', payBy: until.toISOString() },
      });
      expect((await pay.payment(providerRef)).status).toBe('pending');
      expect(await pay.outbox()).toMatchObject([
        {
          type: 'order.voucher_ready',
          payload: { orderNumber: order.orderNumber },
        },
      ]);

      // Long after a card order would be gone.
      expect(await jobs.releaseExpired(inHours(4.9))).toBe(0);
    });

    it('never longer than 24 hours after she ordered', async () => {
      const placed = await pay.cardOrder();
      await give(placed, inHours(72));
      const saved = await pay.order(placed.order.orderNumber);
      expect(saved.voucher.payBy.getTime()).toBe(
        saved.createdAt.getTime() + 24 * HOUR,
      );
      expect(await jobs.releaseExpired(inHours(23.9))).toBe(0);
      expect(await jobs.releaseExpired(inHours(24.2))).toBe(1);
    });

    it('no day from the payment company: 24 hours', async () => {
      const placed = await pay.cardOrder();
      await give(placed, null);
      const saved = await pay.order(placed.order.orderNumber);
      expect(saved.voucher.payBy.getTime()).toBe(
        saved.createdAt.getTime() + 24 * HOUR,
      );
    });

    it('a number that ends soon never makes the usual time shorter', async () => {
      const placed = await pay.cardOrder();
      const before = (await pay.order(placed.order.orderNumber))
        .paymentDeadline;
      await give(placed, new Date(Date.now() + MINUTE));
      const { paymentDeadline } = await pay.order(placed.order.orderNumber);
      expect(paymentDeadline).toEqual(before);
    });

    it('"pending" without a number changes nothing about the order', async () => {
      const { order, providerRef } = await pay.cardOrder();
      const before = await pay.order(order.orderNumber);
      await pay
        .deliver({ providerRef, status: 'pending', amount: order.total })
        .expect(200);
      const after = await pay.order(order.orderNumber);
      expect(after.voucher).toBeNull();
      expect(after.paymentDeadline).toEqual(before.paymentDeadline);
      expect(await pay.outbox()).toHaveLength(0);
    });

    it('a new number on another try does not start the 24 hours again', async () => {
      const placed = await pay.cardOrder();
      const { s, order } = placed;
      await give(placed, inHours(72));
      const again = await t
        .http()
        .post(`/orders/${order.orderNumber}/pay`)
        .set(bearer(s.token))
        .set('Idempotency-Key', 'another-try')
        .expect(201);
      const { providerRef } = again.body.data.payment;
      await give({ order, providerRef }, inHours(90), '555');
      const saved = await pay.order(order.orderNumber);
      expect(saved.voucher.reference).toBe('555');
      expect(saved.voucher.payBy.getTime()).toBe(
        saved.createdAt.getTime() + 24 * HOUR,
      );

      // The first number ends: the second one stays on the order.
      await pay
        .deliver({
          providerRef: placed.providerRef,
          status: 'failed',
          amount: order.total,
        })
        .expect(200);
      expect((await pay.order(order.orderNumber)).voucher.reference).toBe(
        '555',
      );
    });
  });

  it('she gets the number by email, but not when the order is over by then', async () => {
    const relay = t.app.get(OutboxRelayService);
    const waiting = await pay.cardOrder();
    await give(waiting, inHours(5));
    const over = await pay.cardOrder();
    await give(over, inHours(5), '555');
    await t
      .http()
      .post(`/orders/${over.order.orderNumber}/cancel`)
      .set(bearer(over.s.token))
      .send({})
      .expect(200);
    await relay.relayPending();
    await drainQueues(t.app);
    const sent = customerEmails(t.app);
    expect(sent.map(({ to }) => to)).toEqual([waiting.s.email]);
    expect(sent[0].text).toContain('987654321');
    expect(sent[0].text).toContain('http://localhost:3000/order?order=');
  });

  describe('how it ends', () => {
    it('she pays: the order goes on, and we still know how she paid', async () => {
      const placed = await pay.cardOrder();
      const { order, providerRef } = placed;
      await give(placed, inHours(5));
      await pay
        .deliver({ providerRef, status: 'succeeded', amount: order.total })
        .expect(200);
      expect(await pay.order(order.orderNumber)).toMatchObject({
        status: 'pending',
        paymentStatus: 'paid',
        paymentDeadline: null,
        voucher: { reference: '987654321' },
      });
    });

    it('she pays by card after all: the number leaves the order', async () => {
      const placed = await pay.cardOrder();
      const { s, order } = placed;
      await give(placed, inHours(5));
      const again = await t
        .http()
        .post(`/orders/${order.orderNumber}/pay`)
        .set(bearer(s.token))
        .set('Idempotency-Key', 'by-card')
        .expect(201);
      await pay
        .deliver({
          providerRef: again.body.data.payment.providerRef,
          status: 'succeeded',
          amount: order.total,
        })
        .expect(200);
      expect(await pay.order(order.orderNumber)).toMatchObject({
        status: 'pending',
        paymentStatus: 'paid',
        voucher: null,
      });
      expect((await pay.payment(placed.providerRef)).status).toBe('expired');
    });

    it('the number ends unpaid: it leaves the order, which still waits a moment', async () => {
      const placed = await pay.cardOrder();
      const { order, providerRef } = placed;
      await give(placed, inHours(5));
      await pay
        .deliver({ providerRef, status: 'failed', amount: order.total })
        .expect(200);
      expect(await pay.order(order.orderNumber)).toMatchObject({
        status: 'awaiting_payment',
        voucher: null,
      });
    });

    it('nobody pays: cancelled, and the stock is back', async () => {
      const placed = await pay.cardOrder({ stock: 10, quantity: 2 });
      await give(placed, inHours(5));
      expect(await stockOf(placed.p.variantId)).toBe(8);
      expect(await jobs.releaseExpired(inHours(5.2))).toBe(1);
      expect((await pay.order(placed.order.orderNumber)).status).toBe(
        'cancelled',
      );
      expect(await stockOf(placed.p.variantId)).toBe(10);
    });
  });

  describe('the payment company’s message got lost', () => {
    it('about the number: we ask, and find it', async () => {
      const { order, providerRef } = await pay.cardOrder();
      pay.provider.setStatus(providerRef, 'pending', order.total, {
        reference: '321',
        expiresAt: inHours(5),
      });
      expect(await jobs.reconcile(new Date(Date.now() + 11 * MINUTE))).toBe(1);
      expect((await pay.order(order.orderNumber)).voucher.reference).toBe(
        '321',
      );
    });

    it('about the money: we ask once an hour, not every 5 minutes', async () => {
      const placed = await pay.cardOrder();
      const { order, providerRef } = placed;
      await give(placed, inHours(20));
      const asked = jest.spyOn(pay.provider, 'fetchStatus');
      try {
        await jobs.reconcile(inHours(0.5));
        expect(asked).toHaveBeenCalledTimes(0);
        await jobs.reconcile(inHours(1.1));
        await jobs.reconcile(inHours(1.2));
        expect(asked).toHaveBeenCalledTimes(1);
        pay.provider.setStatus(providerRef, 'succeeded', order.total);
        expect(await jobs.reconcile(inHours(2.2))).toBe(1);
      } finally {
        asked.mockRestore();
      }
      expect((await pay.order(order.orderNumber)).paymentStatus).toBe('paid');
    });

    it('we ask a last time before we cancel', async () => {
      const placed = await pay.cardOrder();
      const { order, providerRef } = placed;
      await give(placed, inHours(5));
      pay.provider.setStatus(providerRef, 'succeeded', order.total);
      expect(await jobs.releaseExpired(inHours(5.2))).toBe(0);
      expect(await pay.order(order.orderNumber)).toMatchObject({
        status: 'pending',
        paymentStatus: 'paid',
      });
    });
  });

  it('at most 3 orders wait for a number: they hold stock and cost nothing', async () => {
    const { variantId } = await shop.product({ price: 10000, stock: 100 });
    const s = await shop.shopper();
    const place = async (paymentMethod: 'cod' | 'card', status: number) => {
      await shop.addToCart(s.token, variantId);
      return shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: await shop.shownTotal(s.token),
          paymentMethod,
        })
        .expect(status);
    };
    const first = await place('card', 201);
    for (const res of [
      first,
      await place('card', 201),
      await place('card', 201),
    ]) {
      const order = res.body.data;
      await give(
        { order, providerRef: order.payment.providerRef },
        inHours(5),
        order.orderNumber,
      );
    }
    const res = await place('card', 409);
    expect(res.body).toMatchObject({
      code: 'TOO_MANY_UNPAID_ORDERS',
      data: { open: 3, max: 3 },
    });
    // One of them cancelled: there is room again. (Her cart is still full.)
    await t
      .http()
      .post(`/orders/${first.body.data.orderNumber}/cancel`)
      .set(bearer(s.token))
      .send({})
      .expect(200);
    await place('card', 201);
  });
});
