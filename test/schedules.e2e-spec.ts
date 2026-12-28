import { SchedulesService } from '../src/jobs/schedules.service';
import { MAINTENANCE_QUEUE } from '../src/jobs/queues';
import { PaymentJobsService } from '../src/orders/payment-jobs.service';
import { customerEmails, drainQueues, fakeEmails, queueOf } from './utils/jobs';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';

/**
 * Phase 5, Step 6: @Cron ran in EVERY server. Now each schedule lives once
 * in Redis, and each tick becomes ONE job that ONE worker takes.
 */
describe('Scheduled jobs on many servers (e2e)', () => {
  let t: TestContext;
  let t2: TestContext; // a second server, same Redis + database
  let shop: ReturnType<typeof shopHelpers>;
  let pay: ReturnType<typeof paymentHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
    t2 = await createTestApp({ role: 'worker' });
    shop = shopHelpers(t);
    pay = paymentHelpers(t, shop);
  });
  afterAll(async () => {
    await t2.close();
    await t.close();
  });
  beforeEach(async () => {
    await t.resetDb();
    await shop.init();
    fakeEmails(t.app).reset();
    fakeEmails(t2.app).reset();
  });
  afterEach(() => jest.restoreAllMocks());

  const maintenance = () => queueOf(t.app, MAINTENANCE_QUEUE);

  it('two servers starting up register every schedule ONCE', async () => {
    await Promise.all([
      t.app.get(SchedulesService).register(),
      t2.app.get(SchedulesService).register(),
    ]);
    const schedulers = await maintenance().getJobSchedulers();
    expect(schedulers.map((s) => s.key).sort()).toEqual([
      'check-product-summaries',
      'clean-uploads',
      'daily-sales-report',
      'outbox-relay',
      'reconcile-payments',
      'release-expired-payments',
      'repair-ratings',
      'send-stock-alerts',
    ]);
    // 02:00 Cairo time, whatever time zone the server runs in.
    const report = schedulers.find((s) => s.key === 'daily-sales-report');
    expect(report).toMatchObject({ pattern: '0 2 * * *', tz: 'Africa/Cairo' });
  });

  it('a schedule deleted from the code is removed from Redis', async () => {
    await maintenance().upsertJobScheduler('old-cleanup', { every: 60_000 });
    await t.app.get(SchedulesService).register();
    const keys = (await maintenance().getJobSchedulers()).map((s) => s.key);
    expect(keys).not.toContain('old-cleanup');
  });

  it('one tick, two workers: the job runs once', async () => {
    const a = jest.spyOn(t.app.get(PaymentJobsService), 'releaseExpired');
    const b = jest.spyOn(t2.app.get(PaymentJobsService), 'releaseExpired');
    await maintenance().add('release-expired-payments', {});
    await drainQueues(t.app);
    expect(a.mock.calls.length + b.mock.calls.length).toBe(1);
  });

  it('the deadline job releases an unpaid card order', async () => {
    const { order } = await pay.cardOrder();
    await t
      .getModel('Order')
      .updateOne(
        { orderNumber: order.orderNumber },
        { paymentDeadline: new Date(Date.now() - 1000) },
      );
    await maintenance().add('release-expired-payments', {});
    await drainQueues(t.app);
    expect((await pay.order(order.orderNumber)).status).toBe('cancelled');
  });

  it('the relay job delivers the outbox (order confirmation email)', async () => {
    const s = await shop.shopper();
    const p = await shop.product();
    await shop.addToCart(s.token, p.variantId, 1);
    await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);

    await maintenance().add('outbox-relay', {});
    await drainQueues(t.app);
    const sent = [...customerEmails(t.app), ...customerEmails(t2.app)];
    expect(sent.map((e) => e.to)).toEqual([s.email]);
  });

  it('an unknown maintenance job fails without retries', async () => {
    await maintenance().add('defragment-the-cloud', {});
    await drainQueues(t.app);
    const [dead] = await maintenance().getFailed();
    expect(dead).toMatchObject({
      name: 'defragment-the-cloud',
      attemptsMade: 1,
    });
  });
});
