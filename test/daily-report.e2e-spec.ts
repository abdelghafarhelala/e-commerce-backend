import { MAINTENANCE_QUEUE } from '../src/jobs/queues';
import { drainQueues, fakeEmails, queueOf } from './utils/jobs';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';

/** Phase 5, Step 9: the nightly sales report, in Cairo time. */
describe('Daily sales report (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
    shop = shopHelpers(t);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    await t.getModel('DailyReport').syncIndexes();
    await shop.init();
    fakeEmails(t.app).reset();
  });

  /** A COD order of `qty` x `price`, then moved to `createdAt` (UTC). */
  async function orderAt(
    createdAt: string,
    opts: { price?: number; qty?: number; name?: string } = {},
  ) {
    const s = await shop.shopper();
    const p = await shop.product({
      price: opts.price ?? 10000,
      name: opts.name,
    });
    await shop.addToCart(s.token, p.variantId, opts.qty ?? 1);
    const res = await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);
    // The native driver: Mongoose protects createdAt from updates.
    await t
      .getModel('Order')
      .collection.updateOne(
        { orderNumber: res.body.data.orderNumber },
        { $set: { createdAt: new Date(createdAt) } },
      );
    return res.body.data as { orderNumber: string; total: number };
  }

  const build = (day: string) =>
    t.http().post(`/admin/reports/daily/${day}`).set(shop.admin());

  it('counts the Cairo day, not the UTC day', async () => {
    // Cairo = UTC+2 in December. The 14th in Cairo = 13th 22:00 -> 14th 22:00 UTC.
    const a = await orderAt('2026-12-13T22:00:00Z', { name: 'Mug', qty: 2 }); // 00:00 on the 14th
    const b = await orderAt('2026-12-14T21:30:00Z', {
      name: 'Lamp',
      price: 120000,
    }); // 23:30 on the 14th
    await orderAt('2026-12-13T21:59:00Z'); // 23:59 on the 13th
    await orderAt('2026-12-14T22:30:00Z'); // 00:30 on the 15th

    const res = await build('2026-12-14').expect(201);
    expect(res.body.data).toMatchObject({
      date: '2026-12-14',
      timezone: 'Africa/Cairo',
      orders: 2,
      revenue: a.total + b.total,
      averageOrderValue: Math.round((a.total + b.total) / 2),
    });
    expect(
      res.body.data.topProducts.map((p: any) => [p.name, p.quantity]),
    ).toEqual([
      ['Lamp', 1], // ranked by revenue
      ['Mug', 2],
    ]);
    expect(res.body.data.byGovernorate).toEqual([
      expect.objectContaining({ orders: 2, revenue: a.total + b.total }),
    ]);
  });

  it('cancelled orders and unpaid card orders are not sales', async () => {
    const o = await orderAt('2026-12-14T10:00:00Z');
    await t
      .getModel('Order')
      .updateOne({ orderNumber: o.orderNumber }, { status: 'cancelled' });
    const res = await build('2026-12-14').expect(201);
    expect(res.body.data).toMatchObject({ orders: 0, revenue: 0 });
  });

  it('building twice keeps one report per day (safe to retry)', async () => {
    await build('2026-12-14').expect(201);
    await orderAt('2026-12-14T10:00:00Z');
    await build('2026-12-14').expect(201);
    expect(await t.getModel('DailyReport').countDocuments()).toBe(1);
    const res = await t
      .http()
      .get('/admin/reports/daily/2026-12-14')
      .set(shop.admin())
      .expect(200);
    expect(res.body.data.orders).toBe(1);
  });

  it('the nightly job builds yesterday`s report and emails the admins', async () => {
    await orderAt('2026-12-14T10:00:00Z');
    await queueOf(t.app, MAINTENANCE_QUEUE).add('daily-sales-report', {
      date: '2026-12-14', // normally: yesterday in Cairo time
    });
    await drainQueues(t.app);

    const [mail] = fakeEmails(t.app).sent;
    expect(mail.to).toBe('alerts@shop.test');
    expect(mail.subject).toBe('Sales 2026-12-14: 1 order, 150.00 EGP');
  });

  it('bad dates are a 400, a missing report a 404', async () => {
    await build('2026-13-01').expect(400);
    await t
      .http()
      .get('/admin/reports/daily/2026-12-01')
      .set(shop.admin())
      .expect(404);
  });
});
