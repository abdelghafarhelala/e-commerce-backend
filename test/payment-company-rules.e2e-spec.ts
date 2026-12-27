import { PaymentJobsService } from '../src/orders/payment-jobs.service';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * What a payment company like Paymob needs from us: she can try again on the
 * same page after a refused card, a wallet can pay, its answer to a refund is
 * already the news, and it does not notice when we ask for a refund twice.
 */
describe('Payment company rules (e2e)', () => {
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
    pay.provider.refundsAsked = 0;
    pay.provider.confirmsRefundsAtOnce = false;
  });
  afterAll(() => t.close());

  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);
  const paid = async (method?: 'card' | 'wallet') => {
    const o = await pay.cardOrder({ quantity: 2 });
    await pay
      .deliver({
        providerRef: o.providerRef,
        status: 'succeeded',
        amount: o.order.total,
        method,
      })
      .expect(200);
    return o;
  };
  const admin = (path: string, body: object = {}) =>
    t.http().post(path).set(shop.admin()).send(body);

  it('the order says what paid it: a card, a wallet, or we were not told', async () => {
    for (const method of ['card', 'wallet', undefined] as const) {
      const { order, s } = await paid(method);
      const res = await t
        .http()
        .get(`/orders/${order.orderNumber}`)
        .set(bearer(s.token))
        .expect(200);
      expect(res.body.data.paidWith).toBe(method ?? null);
    }
  });

  describe('a refused card, then a good one on the same page', () => {
    const refused = async () => {
      const o = await pay.cardOrder();
      const { total: amount } = o.order;
      await pay
        .deliver({ providerRef: o.providerRef, status: 'failed', amount })
        .expect(200);
      return o;
    };

    it('the message about the good one got lost: asked before we cancel', async () => {
      const { order, providerRef } = await refused();
      pay.provider.setStatus(providerRef, 'succeeded', order.total);
      expect(await jobs.releaseExpired(inMinutes(60))).toBe(0);
      expect(await pay.order(order.orderNumber)).toMatchObject({
        status: 'pending',
        paymentStatus: 'paid',
      });
    });

    it('she stopped trying: cancelled as always', async () => {
      const { order, providerRef } = await refused();
      pay.provider.setStatus(providerRef, 'failed', order.total);
      expect(await jobs.releaseExpired(inMinutes(60))).toBe(1);
      expect((await pay.order(order.orderNumber)).status).toBe('cancelled');
    });
  });

  it('its answer to a refund already says "done": no waiting for a message', async () => {
    pay.provider.confirmsRefundsAtOnce = true;
    const { order, providerRef } = await paid();
    const res = await admin(`/admin/orders/${order.orderNumber}/refund`).expect(
      200,
    );
    expect(res.body.data.paymentStatus).toBe('refunded');
    expect((await pay.payment(providerRef)).status).toBe('refunded');
    expect((await pay.outbox()).map((o: any) => o.type)).toEqual([
      'order.paid',
      'order.refunded',
    ]);
  });

  describe('a part of the money', () => {
    async function twoReturns() {
      const o = await paid();
      for (const status of [
        'confirmed',
        'processing',
        'shipped',
        'delivered',
      ]) {
        await t
          .http()
          .patch(`/admin/orders/${o.order.orderNumber}/status`)
          .set(shop.admin())
          .send({ status })
          .expect(200);
      }
      const numbers: string[] = [];
      for (let i = 0; i < 2; i++) {
        const res = await t
          .http()
          .post(`/orders/${o.order.orderNumber}/returns`)
          .set(bearer(o.s.token))
          .send({
            variantId: o.p.variantId,
            quantity: 1,
            kind: 'refund',
            reason: 'broken',
          })
          .expect(201);
        numbers.push(res.body.data.returnNumber as string);
        await admin(`/admin/returns/${numbers[i]}/approve`).expect(200);
      }
      return { ...o, numbers };
    }
    const receive = (number: string) =>
      admin(`/admin/returns/${number}/receive`, { restock: true });
    const refundOf = async (returnNumber: string) =>
      (await t.getModel<any>('ReturnRequest').findOne({ returnNumber }).lean())
        .refund;

    it('done at once, and the next part says how much already went back', async () => {
      pay.provider.confirmsRefundsAtOnce = true;
      const { order, numbers } = await twoReturns();
      const first = await receive(numbers[0]).expect(200);
      expect(first.body.data.refund.status).toBe('done');
      expect((await pay.order(order.orderNumber)).paymentStatus).toBe('paid');

      await receive(numbers[1]).expect(200);
      const asked = (n: number) =>
        pay.provider.refunds.get(`return:${numbers[n]}`);
      expect(asked(0)?.alreadyRefunded).toBe(0);
      expect(asked(1)?.alreadyRefunded).toBe(asked(0)?.amount);
      expect((await pay.order(order.orderNumber)).paymentStatus).toBe(
        'refunded',
      );
      const flagged = await t
        .getModel<any>('WebhookEvent')
        .countDocuments({ result: 'flagged' });
      expect(flagged).toBe(0);
    });

    it('two clicks at the same moment: the company is asked once', async () => {
      const { numbers } = await twoReturns();
      pay.provider.failNextRefund();
      await receive(numbers[0]).expect(502);
      pay.provider.refundsAsked = 0;
      await Promise.all(
        [1, 2, 3].map(() =>
          admin(`/admin/returns/${numbers[0]}/refund`).expect(200),
        ),
      );
      expect(pay.provider.refundsAsked).toBe(1);
      expect((await refundOf(numbers[0])).status).toBe('pending');
    });
  });
});
