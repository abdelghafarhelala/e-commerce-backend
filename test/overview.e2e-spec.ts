import { Types } from 'mongoose';
import { dayIn, lastDays, zonedDayRange } from '../src/reports/time-zone';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer } from './utils/users';

const CAIRO = 'Africa/Cairo';

/** The first screen of the dashboard: today, the last 7 days, what to do. */
describe('GET /admin/overview (e2e)', () => {
  let t: TestContext;
  let admin: Record<string, string>;
  let category: string;
  let count = 0;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    const token = await t.loginAsAdmin();
    admin = bearer(token);
    category = await t.createCategory(token);
  });

  const overview = async () =>
    (await t.http().get('/admin/overview').set(admin).expect(200)).body.data;

  const order = (
    createdAt: Date,
    total: number,
    status = 'pending',
    more: Record<string, unknown> = {},
    governorate = 'cairo',
  ) => {
    count += 1;
    return t.getModel('Order').create({
      orderNumber: `ORD-2026-${String(count).padStart(6, '0')}`,
      user: new Types.ObjectId(),
      items: [],
      subtotal: total,
      shippingFee: 0,
      total,
      paymentMethod: 'cod',
      status,
      idempotencyKey: `key-${count}`,
      requestHash: 'x',
      shippingAddress: {
        fullName: 'Sara',
        phone: '01099999999',
        governorate,
        city: 'City',
        street: 'Street',
      },
      createdAt,
      ...more,
    });
  };

  async function product(
    name: string,
    sizes: { stock: number; low?: number; isActive?: boolean }[],
    status = 'published',
  ) {
    const saved = await t.getModel('Product').create({
      name,
      slug: name.toLowerCase(),
      description: name,
      category,
      status,
    });
    await t.getModel('ProductVariant').create(
      sizes.map(({ stock, low, isActive }, i) => ({
        product: saved._id,
        sku: `${name}-${i}`,
        options: { size: `S${i}` },
        price: 10000,
        stock,
        lowStockThreshold: low,
        isActive,
      })),
    );
    return String(saved._id);
  }

  it('an empty shop: zeros', async () => {
    const data = await overview();
    expect(data).toEqual({
      today: { orders: 0, sales: 0 },
      yesterday: { orders: 0, sales: 0 },
      toConfirm: 0,
      lowStock: 0,
      lowSizes: [],
    });
  });

  it('counts by the day in Cairo, by the rule of the sales report', async () => {
    const [today] = lastDays(new Date(), CAIRO, 1);
    const { from } = zonedDayRange(today, CAIRO);
    const before = (ms: number) => new Date(from.getTime() - ms);
    await order(from, 10000); // the first moment of today
    await order(new Date(), 5000, 'delivered');
    await order(new Date(), 70000, 'cancelled');
    await order(new Date(), 70000, 'awaiting_payment');
    await order(before(1), 3000); // the last moment of yesterday
    await order(before(8 * 86_400_000), 90000); // too old

    const data = await overview();
    expect(data.today).toEqual({ orders: 2, sales: 15000 });
    expect(data.yesterday).toEqual({ orders: 1, sales: 3000 });
    // Waiting is waiting, however old.
    expect(data.toConfirm).toBe(3);
  });

  it('sizes that are running low, the lowest first', async () => {
    const hat = await product('Hat', [
      { stock: 3 },
      { stock: 0 }, // sold out: nothing left to run low
      { stock: 6 }, // the limit is 5
      { stock: 1, isActive: false },
    ]);
    const coat = await product('Coat', [{ stock: 1 }, { stock: 8, low: 10 }]);
    await product('Draft', [{ stock: 1 }], 'draft');

    const { lowSizes, lowStock } = await overview();
    expect(lowSizes).toEqual([
      expect.objectContaining({
        sku: 'COAT-0',
        stock: 1,
        options: { size: 'S0' },
        product: { id: coat, name: 'Coat', image: null },
      }),
      expect.objectContaining({ sku: 'HAT-0', stock: 3 }),
      expect.objectContaining({ sku: 'COAT-1', stock: 8 }),
    ]);
    expect(lowSizes[1].product.id).toBe(hat);
    // The same number as above the product list.
    const totals = await t.http().get('/products/totals').set(admin);
    expect(lowStock).toBe(totals.body.data.lowStock);
  });

  it('at most six sizes', async () => {
    await product(
      'Hat',
      Array.from({ length: 8 }, () => ({ stock: 2 })),
    );
    expect((await overview()).lowSizes).toHaveLength(6);
  });

  it('00:30 in Cairo is already the new day', () => {
    const now = new Date('2026-12-14T22:30:00Z');
    expect(dayIn(now, CAIRO)).toBe('2026-12-15');
    expect(lastDays(now, CAIRO, 3)).toEqual([
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
    ]);
  });

  describe('the charts', () => {
    const charts = async (query = '') =>
      (
        await t
          .http()
          .get(`/admin/overview/charts${query}`)
          .set(admin)
          .expect(200)
      ).body.data;
    const item = (product: Types.ObjectId, name: string, quantity: number) => ({
      product,
      variant: new Types.ObjectId(),
      name,
      sku: name,
      unitPrice: 1000,
      finalUnitPrice: 1000,
      quantity,
      lineTotal: quantity * 1000,
    });

    it('30 days unless asked, every day there, only 7, 30 or 90', async () => {
      const month = await charts();
      expect(month).toMatchObject({
        statuses: [],
        topProducts: [],
        governorates: [],
      });
      expect(month.days).toEqual(
        lastDays(new Date(), CAIRO, 30).map((date) => ({
          date,
          orders: 0,
          sales: 0,
        })),
      );
      expect((await charts('?days=7')).days).toHaveLength(7);
      expect((await charts('?days=90')).days).toHaveLength(90);
      for (const bad of ['8', '0', '100000', 'x']) {
        await t
          .http()
          .get(`/admin/overview/charts?days=${bad}`)
          .set(admin)
          .expect(400);
      }
    });

    it('sales by day; every status is counted, sold or not', async () => {
      const [yesterday, today] = lastDays(new Date(), CAIRO, 2);
      const { from } = zonedDayRange(today, CAIRO);
      await order(from, 10000);
      await order(from, 5000, 'delivered');
      await order(from, 70000, 'cancelled');
      await order(new Date(from.getTime() - 1), 3000);
      await order(new Date(from.getTime() - 40 * 86_400_000), 90000);

      const { days, statuses } = await charts();
      expect(days.slice(-2)).toEqual([
        { date: yesterday, orders: 1, sales: 3000 },
        { date: today, orders: 2, sales: 15000 },
      ]);
      expect(statuses).toEqual(
        expect.arrayContaining([
          { status: 'pending', orders: 2 },
          { status: 'delivered', orders: 1 },
          { status: 'cancelled', orders: 1 },
        ]),
      );
      expect(statuses).toHaveLength(3);
    });

    it('the five best sellers, and the places that buy most', async () => {
      const ids = Array.from({ length: 6 }, () => new Types.ObjectId());
      const now = new Date();
      await order(
        now,
        9000,
        'pending',
        { items: ids.map((id, i) => item(id, `P${i}`, i + 1)) },
        'giza',
      );
      // The same product, renamed since: one row, by the newest name.
      await order(
        new Date(now.getTime() + 1),
        20000,
        'delivered',
        { items: [item(ids[0], 'New name', 9)] },
        'cairo',
      );
      await order(now, 99000, 'cancelled', { items: [item(ids[1], 'P1', 99)] });

      const { topProducts, governorates } = await charts('?days=7');
      expect(topProducts).toHaveLength(5);
      expect(topProducts[0]).toEqual({
        id: String(ids[0]),
        name: 'New name',
        quantity: 10,
        sales: 10000,
      });
      expect(topProducts[1]).toMatchObject({ name: 'P5', quantity: 6 });
      expect(governorates).toEqual([
        { governorate: 'cairo', orders: 1, sales: 20000 },
        { governorate: 'giza', orders: 1, sales: 9000 },
      ]);
    });
  });
});
