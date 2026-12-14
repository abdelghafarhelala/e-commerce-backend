import { PaymentJobsService } from '../src/orders/payment-jobs.service';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

/** Phase 4, Step 7: when the webhook never comes, ASK the provider. */
describe('Payment reconciliation (e2e)', () => {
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
  });
  afterAll(() => t.close());

  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);

  it('a lost "succeeded" webhook is recovered through the SAME processing path', async () => {
    const { order, providerRef } = await pay.cardOrder();
    pay.provider.setStatus(providerRef, 'succeeded', order.total);

    expect(await jobs.reconcile(inMinutes(11))).toBe(1);

    expect(await pay.order(order.orderNumber)).toMatchObject({
      status: 'pending',
      paymentStatus: 'paid',
    });
    const event = await pay.event(`reconcile:${providerRef}:succeeded`);
    expect(event).toMatchObject({ result: 'processed' });
    expect(event.payload.source).toBe('reconciliation');
    expect(await pay.outbox()).toHaveLength(1);
  });

  it('only checks payments older than the threshold', async () => {
    const { order, providerRef } = await pay.cardOrder();
    pay.provider.setStatus(providerRef, 'succeeded', order.total);
    expect(await jobs.reconcile(inMinutes(5))).toBe(0);
    expect((await pay.order(order.orderNumber)).paymentStatus).toBe('unpaid');
  });

  it('nothing known at the provider, or still pending: nothing changes', async () => {
    const a = await pay.cardOrder();
    const b = await pay.cardOrder();
    pay.provider.setStatus(b.providerRef, 'pending', b.order.total);
    expect(await jobs.reconcile(inMinutes(11))).toBe(0);
    expect((await pay.payment(a.providerRef)).status).toBe('created');
    expect((await pay.payment(b.providerRef)).status).toBe('created');
  });

  it('the real webhook arriving later is harmless (paid once, one outbox row)', async () => {
    const { order, providerRef } = await pay.cardOrder();
    pay.provider.setStatus(providerRef, 'succeeded', order.total);
    await jobs.reconcile(inMinutes(11));

    const res = await pay
      .deliver({ providerRef, status: 'succeeded', amount: order.total })
      .expect(200);
    expect(res.body.data.result).toBe('ignored');
    expect(await pay.outbox()).toHaveLength(1);
  });

  it('a failed payment found by reconciliation is recorded', async () => {
    const { order, providerRef } = await pay.cardOrder();
    pay.provider.setStatus(providerRef, 'failed', order.total);
    expect(await jobs.reconcile(inMinutes(11))).toBe(1);
    expect((await pay.payment(providerRef)).status).toBe('failed');
    expect((await pay.order(order.orderNumber)).status).toBe(
      'awaiting_payment',
    );
  });
});
