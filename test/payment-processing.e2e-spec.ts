import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

/** Phase 4, Step 5: each event processed once, in order, and checked. */
describe('Payment event processing (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let pay: ReturnType<typeof paymentHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
    await t.getModel('WebhookEvent').syncIndexes();
    await t.getModel('OutboxMessage').syncIndexes();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    pay = paymentHelpers(t, shop);
  });
  afterAll(() => t.close());

  it('"succeeded" marks the order paid, moves it to pending, and writes ONE outbox row', async () => {
    const { order, providerRef } = await pay.cardOrder();
    const res = await pay
      .deliver({
        providerRef,
        status: 'succeeded',
        amount: order.total,
        eventId: 'evt_ok',
      })
      .expect(200);
    expect(res.body.data.result).toBe('processed');

    const paid = await pay.order(order.orderNumber);
    expect(paid).toMatchObject({
      status: 'pending',
      paymentStatus: 'paid',
      paymentDeadline: null,
    });
    expect(paid.paidAt).toBeInstanceOf(Date);
    expect(paid.statusHistory.at(-1)).toMatchObject({
      from: 'awaiting_payment',
      to: 'pending',
      byRole: 'system',
      reason: 'payment received',
    });

    const payment = await pay.payment(providerRef);
    expect(payment.status).toBe('succeeded');
    expect(payment.providerTransactionId).toBeTruthy();

    const outbox = await pay.outbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      type: 'order.paid',
      payload: { orderNumber: order.orderNumber },
    });
    expect((await pay.event('evt_ok')).result).toBe('processed');
  });

  it('the same event 3 times in a row, then 5 in parallel: processed once', async () => {
    const { order, providerRef } = await pay.cardOrder();
    const e = {
      providerRef,
      status: 'succeeded' as const,
      amount: order.total,
      eventId: 'evt_dup',
    };
    await pay.deliver(e).expect(200);
    for (let i = 0; i < 2; i++) {
      const res = await pay.deliver(e).expect(200); // 200: else the provider retries forever
      expect(res.body.data.result).toBe('duplicate');
    }
    const parallel = await Promise.all(
      Array.from({ length: 5 }, () => pay.deliver(e)),
    );
    expect(parallel.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);

    expect(await pay.outbox()).toHaveLength(1);
    expect(await t.getModel('WebhookEvent').countDocuments()).toBe(1);
  });

  it('5 DIFFERENT "succeeded" events for one payment in parallel: still paid once', async () => {
    const { order, providerRef } = await pay.cardOrder();
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        pay.deliver({
          providerRef,
          status: 'succeeded',
          amount: order.total,
          eventId: `evt_${i}`,
        }),
      ),
    );
    const outcomes = results.map((r) => r.body.data.result).sort();
    expect(outcomes.filter((o) => o === 'processed')).toHaveLength(1);
    expect(await pay.outbox()).toHaveLength(1);
  });

  it('a "pending" arriving AFTER "succeeded" is ignored (never moves back)', async () => {
    const { order, providerRef } = await pay.cardOrder();
    await pay
      .deliver({ providerRef, status: 'succeeded', amount: order.total })
      .expect(200);
    const res = await pay
      .deliver({
        providerRef,
        status: 'pending',
        amount: order.total,
        eventId: 'evt_late',
      })
      .expect(200);
    expect(res.body.data.result).toBe('ignored');
    expect((await pay.event('evt_late')).note).toMatch(/succeeded/);
    expect((await pay.payment(providerRef)).status).toBe('succeeded');
    expect((await pay.order(order.orderNumber)).paymentStatus).toBe('paid');
  });

  it('"failed" leaves the order waiting; a later success on the same session pays it', async () => {
    const { order, providerRef } = await pay.cardOrder();
    await pay
      .deliver({ providerRef, status: 'failed', amount: order.total })
      .expect(200);
    expect((await pay.payment(providerRef)).status).toBe('failed');
    expect((await pay.order(order.orderNumber)).status).toBe(
      'awaiting_payment',
    );

    await pay
      .deliver({ providerRef, status: 'succeeded', amount: order.total })
      .expect(200);
    expect((await pay.order(order.orderNumber)).paymentStatus).toBe('paid');
  });

  it('a wrong amount or currency is FLAGGED for a human, not marked paid', async () => {
    const { order, providerRef } = await pay.cardOrder();
    const cheap = await pay
      .deliver({
        providerRef,
        status: 'succeeded',
        amount: 100,
        eventId: 'evt_cheap',
      })
      .expect(200);
    expect(cheap.body.data.result).toBe('flagged');
    expect((await pay.event('evt_cheap')).note).toMatch(/amount/);

    await pay
      .deliver({
        providerRef,
        status: 'succeeded',
        amount: order.total,
        currency: 'USD',
      })
      .expect(200);

    expect((await pay.order(order.orderNumber)).status).toBe(
      'awaiting_payment',
    );
    expect((await pay.payment(providerRef)).status).toBe('created');
    expect(await pay.outbox()).toHaveLength(0);
  });

  it('an unknown payment reference is 200 and flagged', async () => {
    const res = await pay
      .deliver({
        providerRef: 'fake_nope',
        status: 'succeeded',
        amount: 1,
        eventId: 'evt_x',
      })
      .expect(200);
    expect(res.body.data.result).toBe('flagged');
    expect((await pay.event('evt_x')).note).toMatch(/unknown/);
  });

  it('a second attempt that ALSO succeeds is flagged (paid twice: needs a refund)', async () => {
    const { s, order, providerRef } = await pay.cardOrder();
    // A second attempt, started before the first one was confirmed.
    const second = await t
      .http()
      .post(`/orders/${order.orderNumber}/pay`)
      .set('Authorization', `Bearer ${s.token}`)
      .set('Idempotency-Key', 'second-try')
      .expect(201);
    const ref2 = second.body.data.payment.providerRef;

    await pay
      .deliver({ providerRef, status: 'succeeded', amount: order.total })
      .expect(200);
    const res = await pay
      .deliver({
        providerRef: ref2,
        status: 'succeeded',
        amount: order.total,
        eventId: 'evt_twice',
      })
      .expect(200);
    expect(res.body.data.result).toBe('flagged');
    expect((await pay.event('evt_twice')).note).toMatch(/already paid/);
    expect(await pay.outbox()).toHaveLength(1);
  });
});
