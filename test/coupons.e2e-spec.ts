import { Types } from 'mongoose';
import { PaymentJobsService } from '../src/orders/payment-jobs.service';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * Phase 9, Step 1: coupons.
 * Shipping in tests: 5000, free from a subtotal of 100000 (after the coupon).
 */
describe('Coupons (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
  });
  afterAll(() => t.close());

  const DAY = 24 * 60 * 60 * 1000;

  async function coupon(body: Record<string, unknown> = {}) {
    const res = await t
      .http()
      .post('/admin/coupons')
      .set(shop.admin())
      .send({
        code: `C${Date.now()}${Math.floor(Math.random() * 1e6)}`,
        type: 'percent',
        value: 10,
        ...body,
      })
      .expect(201);
    return res.body.data as { id: string; code: string };
  }

  /** A shopper with `price` worth of one product in the cart. */
  async function shopperWithCart(price = 50000, variantId?: string) {
    const s = await shop.shopper();
    const id =
      variantId ?? (await shop.product({ price, stock: 1000 })).variantId;
    await shop.addToCart(s.token, id, 1);
    return s;
  }

  const preview = (token: string, code: string) =>
    t.http().post('/cart/coupon/preview').set(bearer(token)).send({ code });

  describe('preview', () => {
    it('shows the discount and the total after it', async () => {
      const c = await coupon({ code: 'ramadan25', type: 'percent', value: 25 });
      expect(c.code).toBe('RAMADAN25'); // stored in upper case
      const s = await shopperWithCart(80000);

      const res = await preview(s.token, ' Ramadan25 ').expect(200);
      // 80000 - 20000 = 60000, below free shipping => + 5000
      expect(res.body.data).toMatchObject({
        code: 'RAMADAN25',
        subtotal: 80000,
        discount: 20000,
        shippingFee: 5000,
        totalAfter: 65000,
      });
    });

    it('works for a guest cart too', async () => {
      const c = await coupon({ type: 'fixed', value: 5000 });
      const { variantId } = await shop.product({ price: 30000 });
      const added = await t
        .http()
        .post('/cart/items')
        .send({ variantId, quantity: 1 })
        .expect(201);
      const res = await t
        .http()
        .post('/cart/coupon/preview')
        .set('X-Cart-Token', added.body.data.cartToken as string)
        .send({ code: c.code })
        .expect(200);
      expect(res.body.data.discount).toBe(5000);
    });

    it('says why a code does not work', async () => {
      const s = await shopperWithCart(10000);
      const reasons: Record<string, string> = {};
      const cases: [string, Record<string, unknown>][] = [
        ['NOT_STARTED', { startsAt: new Date(Date.now() + DAY).toISOString() }],
        ['EXPIRED', { endsAt: new Date(Date.now() - DAY).toISOString() }],
        ['INACTIVE', { isActive: false }],
        ['MIN_SUBTOTAL', { minSubtotal: 20000 }],
        ['USED_UP', { maxUses: 1 }],
      ];
      for (const [expected, body] of cases) {
        const c = await coupon(body);
        if (expected === 'USED_UP') {
          await t
            .getModel('Coupon')
            .updateOne({ _id: new Types.ObjectId(c.id) }, { usedCount: 1 });
        }
        const res = await preview(s.token, c.code).expect(400);
        expect(res.body.code).toBe('COUPON_INVALID');
        reasons[expected] = res.body.data.reason as string;
      }
      const missing = await preview(s.token, 'NOPE').expect(400);
      reasons.NOT_FOUND = missing.body.data.reason as string;
      expect(reasons).toEqual({
        NOT_STARTED: 'NOT_STARTED',
        EXPIRED: 'EXPIRED',
        INACTIVE: 'INACTIVE',
        MIN_SUBTOTAL: 'MIN_SUBTOTAL',
        USED_UP: 'USED_UP',
        NOT_FOUND: 'NOT_FOUND',
      });
    });

    it('refuses a bad body', async () => {
      const s = await shopperWithCart();
      await preview(s.token, '').expect(400);
      await t
        .http()
        .post('/cart/coupon/preview')
        .set(bearer(s.token))
        .send({ code: { $ne: null } })
        .expect(400);
    });

    it('is rate limited: 30 tries a minute, so nobody can guess codes', async () => {
      const s = await shopperWithCart();
      for (let i = 0; i < 30; i++) {
        await preview(s.token, `GUESS${i}`).expect(400);
      }
      await preview(s.token, 'GUESS30').expect(429);
    });
  });

  describe('checkout with a coupon', () => {
    it('takes the discount off, keeps a snapshot on the order, counts the use', async () => {
      const c = await coupon({ type: 'percent', value: 10 });
      const s = await shopperWithCart(50000);
      // 50000 - 5000 + 5000 shipping
      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 50000,
          couponCode: c.code,
        })
        .expect(201);
      expect(res.body.data).toMatchObject({
        subtotal: 50000,
        couponDiscount: 5000,
        shippingFee: 5000,
        total: 50000,
        coupon: { code: c.code, type: 'percent', value: 10, discount: 5000 },
      });
      const stored = await t
        .getModel<{ usedCount: number }>('Coupon')
        .findById(c.id)
        .lean();
      expect(stored?.usedCount).toBe(1);
    });

    it('the total the app showed must include the coupon (409 TOTAL_CHANGED otherwise)', async () => {
      const c = await coupon({ type: 'fixed', value: 1000 });
      const s = await shopperWithCart(50000);
      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 55000,
          couponCode: c.code,
        })
        .expect(409);
      expect(res.body.code).toBe('TOTAL_CHANGED');
      expect(res.body.data).toMatchObject({
        couponDiscount: 1000,
        total: 54000,
      });
    });

    it('a percent coupon never takes off more than maxDiscount', async () => {
      const c = await coupon({
        type: 'percent',
        value: 50,
        maxDiscount: 10000,
      });
      const s = await shopperWithCart(80000);
      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 75000,
          couponCode: c.code,
        })
        .expect(201);
      expect(res.body.data.couponDiscount).toBe(10000);
    });

    it('a fixed coupon bigger than the subtotal: the goods are free, shipping is still paid', async () => {
      const c = await coupon({ type: 'fixed', value: 99999 });
      const s = await shopperWithCart(20000);
      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 5000,
          couponCode: c.code,
        })
        .expect(201);
      expect(res.body.data).toMatchObject({
        couponDiscount: 20000,
        total: 5000,
      });
    });

    it('free shipping is decided on the subtotal AFTER the coupon', async () => {
      const c = await coupon({ type: 'fixed', value: 20000 });
      const s = await shopperWithCart(110000);
      // 110000 - 20000 = 90000 < 100000 => shipping is paid
      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 95000,
          couponCode: c.code,
        })
        .expect(201);
      expect(res.body.data.shippingFee).toBe(5000);
    });

    it('an invalid coupon at checkout is a 400 and places nothing', async () => {
      const c = await coupon({
        endsAt: new Date(Date.now() - DAY).toISOString(),
      });
      const s = await shopperWithCart(50000);
      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 55000,
          couponCode: c.code,
        })
        .expect(400);
      expect(res.body.data.reason).toBe('EXPIRED');
      expect(await t.getModel('Order').countDocuments()).toBe(0);
    });

    it('same Idempotency-Key with a different coupon is a different request (422)', async () => {
      const a = await coupon({ type: 'fixed', value: 1000 });
      const b = await coupon({ type: 'fixed', value: 1000 });
      const s = await shopperWithCart(50000);
      const key = new Types.ObjectId().toString();
      await shop
        .checkout(
          s.token,
          { addressId: s.addressId, expectedTotal: 54000, couponCode: a.code },
          key,
        )
        .expect(201);
      const res = await shop
        .checkout(
          s.token,
          { addressId: s.addressId, expectedTotal: 54000, couponCode: b.code },
          key,
        )
        .expect(422);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('editing the coupon later never changes the order', async () => {
      const c = await coupon({ type: 'percent', value: 10 });
      const s = await shopperWithCart(50000);
      const placed = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 50000,
          couponCode: c.code,
        })
        .expect(201);
      await t
        .http()
        .patch(`/admin/coupons/${c.id}`)
        .set(shop.admin())
        .send({ value: 90 })
        .expect(200);
      const order = await t
        .http()
        .get(`/orders/${placed.body.data.orderNumber}`)
        .set(bearer(s.token))
        .expect(200);
      expect(order.body.data.coupon).toMatchObject({
        value: 10,
        discount: 5000,
      });
      expect(order.body.data.total).toBe(50000);
    });
  });

  describe('the race: many people, the last uses', () => {
    it('200 parallel checkouts on maxUses = 100: exactly 100 get it, the others 409 COUPON_USED_UP and keep their stock', async () => {
      const c = await coupon({ type: 'fixed', value: 1000, maxUses: 100 });
      const { variantId } = await shop.product({ price: 20000, stock: 1000 });
      const shoppers: Awaited<ReturnType<typeof shop.shopper>>[] = [];
      for (let i = 0; i < 200; i += 20) {
        const batch = await Promise.all(
          Array.from({ length: 20 }, () => shopperWithCart(0, variantId)),
        );
        shoppers.push(...batch);
      }

      const started = Date.now();
      const results = await Promise.all(
        shoppers.map((s) =>
          shop.checkout(s.token, {
            addressId: s.addressId,
            expectedTotal: 24000, // 20000 - 1000 + 5000
            couponCode: c.code,
          }),
        ),
      );
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const statuses: Record<string, number> = {};
      for (const r of results) {
        const k = `${r.status} ${r.body.code ?? ''}`.trim();
        statuses[k] = (statuses[k] ?? 0) + 1;
      }
      console.log({ seconds, statuses });

      expect(statuses).toEqual({ '201': 100, '409 COUPON_USED_UP': 100 });
      const stored = await t
        .getModel<{ usedCount: number }>('Coupon')
        .findById(c.id)
        .lean();
      expect(stored?.usedCount).toBe(100);
      expect(await t.getModel('CouponRedemption').countDocuments()).toBe(100);
      const variant = await t
        .getModel<{ stock: number }>('ProductVariant')
        .findById(variantId)
        .lean();
      expect(variant?.stock).toBe(900); // only the winners took stock
    });

    it('"once per customer": the same shopper, 2 parallel checkouts => one wins, one 409 COUPON_ALREADY_USED', async () => {
      const c = await coupon({ type: 'fixed', value: 1000, perUserLimit: 1 });
      const s = await shopperWithCart(20000);
      const results = await Promise.all([
        shop.checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 24000,
          couponCode: c.code,
        }),
        shop.checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 24000,
          couponCode: c.code,
        }),
      ]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409]);
      const loser = results.find((r) => r.status === 409)!;
      // The loser either lost the coupon (unique index) or found the cart
      // already emptied by the winner. Never two orders with the coupon.
      expect(['COUPON_ALREADY_USED', 'CART_EMPTY', 'CART_NOT_READY']).toContain(
        loser.body.code,
      );
      expect(await t.getModel('Order').countDocuments()).toBe(1);

      // A later order: the read check sees the row first (400, with the
      // reason). The 409 above is for the race the read check can't see.
      await shop.addToCart(
        s.token,
        (await shop.product({ price: 20000 })).variantId,
        1,
      );
      const again = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 24000,
          couponCode: c.code,
        })
        .expect(400);
      expect(again.body.data.reason).toBe('ALREADY_USED');
      // ...and the preview says so before checkout.
      const p = await preview(s.token, c.code).expect(400);
      expect(p.body.data.reason).toBe('ALREADY_USED');
    });

    it('a coupon without perUserLimit can be used again by the same shopper', async () => {
      const c = await coupon({ type: 'fixed', value: 1000 });
      const s = await shopperWithCart(20000);
      await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 24000,
          couponCode: c.code,
        })
        .expect(201);
      await shop.addToCart(
        s.token,
        (await shop.product({ price: 20000 })).variantId,
        1,
      );
      await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 24000,
          couponCode: c.code,
        })
        .expect(201);
    });
  });

  describe('cancelling gives the use back', () => {
    it('a shopper cancel: usedCount - 1, and a "once" coupon works again', async () => {
      const c = await coupon({
        type: 'fixed',
        value: 1000,
        perUserLimit: 1,
        maxUses: 1,
      });
      const s = await shopperWithCart(20000);
      const placed = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 24000,
          couponCode: c.code,
        })
        .expect(201);
      await t
        .http()
        .post(`/orders/${placed.body.data.orderNumber}/cancel`)
        .set(bearer(s.token))
        .expect(200);

      const stored = await t
        .getModel<{ usedCount: number }>('Coupon')
        .findById(c.id)
        .lean();
      expect(stored?.usedCount).toBe(0);
      expect(await t.getModel('CouponRedemption').countDocuments()).toBe(0);
      // The cancelled order's cart was emptied at checkout: fill it again.
      await shop.addToCart(
        s.token,
        (await shop.product({ price: 20000 })).variantId,
        1,
      );
      await preview(s.token, c.code).expect(200);
    });

    it('an unpaid card order past its deadline gives it back too', async () => {
      const c = await coupon({ type: 'fixed', value: 1000, maxUses: 5 });
      const s = await shopperWithCart(20000);
      await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: 24000,
          couponCode: c.code,
          paymentMethod: 'card',
        })
        .expect(201);
      expect(
        (
          await t
            .getModel<{ usedCount: number }>('Coupon')
            .findById(c.id)
            .lean()
        )?.usedCount,
      ).toBe(1);

      const released = await t.app
        .get(PaymentJobsService)
        .releaseExpired(new Date(Date.now() + DAY));
      expect(released).toBe(1);
      expect(
        (
          await t
            .getModel<{ usedCount: number }>('Coupon')
            .findById(c.id)
            .lean()
        )?.usedCount,
      ).toBe(0);
    });
  });

  describe('admin', () => {
    it('codes are unique (case ignored)', async () => {
      await coupon({ code: 'SUMMER' });
      const res = await t
        .http()
        .post('/admin/coupons')
        .set(shop.admin())
        .send({ code: 'summer', type: 'fixed', value: 100 })
        .expect(409);
      expect(res.body.code).toBe('COUPON_CODE_TAKEN');
    });

    it('checks the rules: a percent above 100, a negative value, an end before the start', async () => {
      const bad = [
        { code: 'A1', type: 'percent', value: 120 },
        { code: 'A2', type: 'fixed', value: -5 },
        { code: 'A3', type: 'fixed', value: 10.5 },
        {
          code: 'A4',
          type: 'fixed',
          value: 100,
          startsAt: new Date(Date.now() + DAY).toISOString(),
          endsAt: new Date().toISOString(),
        },
        { code: 'has space', type: 'fixed', value: 100 },
      ];
      for (const body of bad) {
        const res = await t
          .http()
          .post('/admin/coupons')
          .set(shop.admin())
          .send(body);
        expect({ body, status: res.status }).toEqual({ body, status: 400 });
      }
      // usedCount is counted by checkouts, never written by an admin.
      const made = await coupon({ usedCount: 50 });
      const stored = await t
        .getModel<{ usedCount: number }>('Coupon')
        .findById(made.id)
        .lean();
      expect(stored?.usedCount).toBe(0);
    });

    it('lists newest first with a cursor, reads one, deactivates', async () => {
      for (let i = 0; i < 3; i++) await coupon();
      const page = await t
        .http()
        .get('/admin/coupons?limit=2')
        .set(shop.admin())
        .expect(200);
      expect(page.body.data).toHaveLength(2);
      expect(page.body.hasMore).toBe(true);
      const next = await t
        .http()
        .get(`/admin/coupons?limit=2&after=${page.body.nextCursor}`)
        .set(shop.admin())
        .expect(200);
      expect(next.body.data).toHaveLength(1);

      const id = page.body.data[0].id as string;
      await t.http().get(`/admin/coupons/${id}`).set(shop.admin()).expect(200);
      const off = await t
        .http()
        .post(`/admin/coupons/${id}/deactivate`)
        .set(shop.admin())
        .expect(200);
      expect(off.body.data.isActive).toBe(false);
    });

    it('every change is in the audit log', async () => {
      const c = await coupon({ value: 10 });
      await t
        .http()
        .patch(`/admin/coupons/${c.id}`)
        .set(shop.admin())
        .send({ value: 15 })
        .expect(200);
      await t
        .http()
        .post(`/admin/coupons/${c.id}/deactivate`)
        .set(shop.admin())
        .expect(200);
      const lines = await t
        .getModel<{ action: string }>('AuditLog')
        .find({ 'target.kind': 'coupon' })
        .sort({ createdAt: 1 })
        .lean();
      expect(lines.map((l) => l.action)).toEqual([
        'coupon.create',
        'coupon.update',
        'coupon.deactivate',
      ]);
    });

    it('shoppers can not see or manage coupons', async () => {
      const s = await shop.shopper();
      await t.http().get('/admin/coupons').set(bearer(s.token)).expect(403);
      await t
        .http()
        .post('/admin/coupons')
        .set(bearer(s.token))
        .send({ code: 'FREE', type: 'percent', value: 100 })
        .expect(403);
    });
  });

  describe('the dashboard list', () => {
    const get = (path: string) =>
      t.http().get(`/admin/coupons${path}`).set(shop.admin()).expect(200);
    const codes = async (query: string) =>
      ((await get(`?page=1${query}`)).body.data as { code: string }[]).map(
        (c) => c.code,
      );
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const change = (code: string, set: object) =>
      t.getModel('Coupon').updateOne({ code }, { $set: set });

    /** One coupon in each state, and one that is two things at once. */
    async function oneOfEach() {
      for (const code of ['ON', 'OFF', 'LATER', 'OVER', 'EMPTY', 'OFF-OVER']) {
        await coupon({ code });
      }
      await change('OFF', { isActive: false });
      await change('LATER', { startsAt: ago(-2), endsAt: ago(-4) });
      await change('OVER', { endsAt: ago(1) });
      await change('EMPTY', { maxUses: 3, usedCount: 3 });
      await change('OFF-OVER', { isActive: false, endsAt: ago(1) });
    }

    it('says in which state each one is, and filters and counts by it', async () => {
      await oneOfEach();
      const all = await get('?page=1&limit=100');
      expect(
        Object.fromEntries(
          (all.body.data as { code: string; state: string }[]).map((c) => [
            c.code,
            c.state,
          ]),
        ),
      ).toEqual({
        ON: 'active',
        OFF: 'off',
        LATER: 'scheduled',
        OVER: 'ended',
        EMPTY: 'used_up',
        'OFF-OVER': 'off',
      });
      // The list asks the database, one coupon asks our code: the same answer.
      for (const c of all.body.data as { id: string; state: string }[]) {
        expect((await get(`/${c.id}`)).body.data.state).toBe(c.state);
      }
      expect(await codes('&state=ended')).toEqual(['OVER']);
      expect(await codes('&state=off')).toEqual(['OFF-OVER', 'OFF']);
      expect((await get('/state-counts')).body.data).toEqual({
        total: 6,
        byState: { active: 1, scheduled: 1, ended: 1, used_up: 1, off: 2 },
      });
      expect(
        (await get('/state-counts?search=ov&state=off')).body.data,
      ).toEqual({
        total: 2,
        byState: { active: 0, scheduled: 0, ended: 1, used_up: 0, off: 1 },
      });
    });

    it('searches by a part of the code, filters by type, in numbered pages', async () => {
      await coupon({ code: 'EID_10' });
      await coupon({ code: 'EID25', type: 'fixed', value: 2500 });
      await coupon({ code: 'SCHOOL' });
      expect(await codes('&search=eid')).toEqual(['EID25', 'EID_10']);
      expect(await codes('&search=.')).toEqual([]); // a dot, not "anything"
      expect(await codes('&type=fixed')).toEqual(['EID25']);

      const second = await get('?page=2&limit=2');
      expect(second.body).toMatchObject({ page: 2, totalPages: 2 });
      expect(second.body.data).toHaveLength(1);
      await t
        .http()
        .get('/admin/coupons?page=1&state=nope')
        .set(shop.admin())
        .expect(400);
    });

    it('totals: how many, how often used, and the money they took off', async () => {
      expect((await get('/totals')).body.data).toEqual({
        total: 0,
        active: 0,
        uses: 0,
        discounts: 0,
      });
      const c = await coupon({ value: 10 });
      const off = await coupon();
      await change(off.code, { isActive: false });
      const orders: string[] = [];
      for (let i = 0; i < 2; i++) {
        const s = await shopperWithCart(50000);
        const placed = await shop
          .checkout(s.token, {
            addressId: s.addressId,
            couponCode: c.code,
            expectedTotal: 50000,
          })
          .expect(201);
        orders.push(placed.body.data.orderNumber as string);
      }
      expect((await get('/totals')).body.data).toEqual({
        total: 2,
        active: 1,
        uses: 2,
        discounts: 10000,
      });
      // A cancelled order gives its use back, and took nothing off.
      await t
        .http()
        .patch(`/admin/orders/${orders[0]}/status`)
        .set(shop.admin())
        .send({ status: 'cancelled' })
        .expect(200);
      expect((await get('/totals')).body.data).toMatchObject({
        uses: 1,
        discounts: 5000,
      });
    });
  });
});
