import { Types } from 'mongoose';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** Phase 3, Steps 6-8: state machine, cancel + stock, reading orders, IDOR. */
describe('Orders (e2e)', () => {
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

  const stockOf = async (id: string) =>
    (await t.getModel<{ stock: number }>('ProductVariant').findById(id).lean())
      ?.stock;

  type Shopper = Awaited<ReturnType<typeof shop.shopper>>;

  async function placeOrder(
    s: Shopper,
    lines: { variantId: string; quantity: number }[],
  ): Promise<any> {
    for (const l of lines) {
      await shop.addToCart(s.token, l.variantId, l.quantity);
    }
    const res = await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);
    return res.body.data;
  }

  const setStatus = (orderNumber: string, status: string, reason?: string) =>
    t
      .http()
      .patch(`/admin/orders/${orderNumber}/status`)
      .set(shop.admin())
      .send({ status, reason });

  const cancelAsCustomer = (s: Shopper, orderNumber: string) =>
    t
      .http()
      .post(`/orders/${orderNumber}/cancel`)
      .set(bearer(s.token))
      .send({ reason: 'changed my mind' });

  describe('reading orders (Step 8)', () => {
    it('lists only my orders, newest first, paginated', async () => {
      const a = await shop.shopper();
      const b = await shop.shopper();
      const p = await shop.product();
      const first = await placeOrder(a, [
        { variantId: p.variantId, quantity: 1 },
      ]);
      const second = await placeOrder(a, [
        { variantId: p.variantId, quantity: 1 },
      ]);
      await placeOrder(b, [{ variantId: p.variantId, quantity: 1 }]);

      const res = await t
        .http()
        .get('/orders')
        .set(bearer(a.token))
        .expect(200);
      expect(res.body.data.map((o: any) => o.orderNumber)).toEqual([
        second.orderNumber,
        first.orderNumber,
      ]);
      expect(res.body.totalPages).toBe(1);
    });

    it("another user's order is a 404 for read AND cancel, and stays unchanged (IDOR)", async () => {
      const a = await shop.shopper();
      const b = await shop.shopper();
      const p = await shop.product({ stock: 5 });
      const order = await placeOrder(a, [
        { variantId: p.variantId, quantity: 2 },
      ]);

      await t
        .http()
        .get(`/orders/${order.orderNumber}`)
        .set(bearer(b.token))
        .expect(404);
      await cancelAsCustomer(b, order.orderNumber).expect(404);

      const mine = await t
        .http()
        .get(`/orders/${order.orderNumber}`)
        .set(bearer(a.token))
        .expect(200);
      expect(mine.body.data.status).toBe('pending');
      expect(await stockOf(p.variantId)).toBe(3);
    });

    it('an order is a snapshot: product and address changes do not change it', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ price: 15050, name: 'Blue Shirt' });
      const order = await placeOrder(s, [
        { variantId: p.variantId, quantity: 1 },
      ]);

      await t
        .http()
        .patch(`/products/${p.productId}`)
        .set(shop.admin())
        .send({ name: 'Renamed Shirt' })
        .expect(200);
      await t
        .http()
        .patch(`/products/${p.productId}/variants/${p.variantId}`)
        .set(shop.admin())
        .send({ price: 99900 })
        .expect(200);
      await t
        .http()
        .patch(`/addresses/${s.addressId}`)
        .set(bearer(s.token))
        .send({ city: 'Moved Away' })
        .expect(200);

      const res = await t
        .http()
        .get(`/orders/${order.orderNumber}`)
        .set(bearer(s.token))
        .expect(200);
      expect(res.body.data.items[0].name).toBe('Blue Shirt');
      expect(res.body.data.items[0].finalUnitPrice).toBe(15050);
      expect(res.body.data.shippingAddress.city).toBe('Nasr City');
    });

    it('admin can list all orders and filter by status and customer email', async () => {
      const a = await shop.shopper();
      const b = await shop.shopper();
      const p = await shop.product();
      const oa = await placeOrder(a, [{ variantId: p.variantId, quantity: 1 }]);
      await placeOrder(b, [{ variantId: p.variantId, quantity: 1 }]);
      await setStatus(oa.orderNumber, 'confirmed').expect(200);

      const all = await t
        .http()
        .get('/admin/orders')
        .set(shop.admin())
        .expect(200);
      expect(all.body.data).toHaveLength(2);
      const confirmed = await t
        .http()
        .get('/admin/orders?status=confirmed')
        .set(shop.admin())
        .expect(200);
      expect(confirmed.body.data.map((o: any) => o.orderNumber)).toEqual([
        oa.orderNumber,
      ]);
      const byEmail = await t
        .http()
        .get(`/admin/orders?email=${encodeURIComponent(b.email)}`)
        .set(shop.admin())
        .expect(200);
      expect(byEmail.body.data).toHaveLength(1);

      await t.http().get('/admin/orders').set(bearer(a.token)).expect(403);
    });
  });

  describe('state machine (Step 6)', () => {
    it('walks the happy path and records who changed what and why', async () => {
      const s = await shop.shopper();
      const p = await shop.product();
      const order = await placeOrder(s, [
        { variantId: p.variantId, quantity: 1 },
      ]);

      for (const status of [
        'confirmed',
        'processing',
        'shipped',
        'delivered',
      ]) {
        await setStatus(order.orderNumber, status, `to ${status}`).expect(200);
      }
      const res = await t
        .http()
        .get(`/admin/orders/${order.orderNumber}`)
        .set(shop.admin())
        .expect(200);
      const history = res.body.data.statusHistory;
      expect(history.map((h: any) => h.to)).toEqual([
        'pending',
        'confirmed',
        'processing',
        'shipped',
        'delivered',
      ]);
      expect(history[4]).toMatchObject({
        from: 'shipped',
        to: 'delivered',
        byRole: 'admin',
        reason: 'to delivered',
      });
    });

    it('rejects transitions that are not in the table with 409 INVALID_STATUS_TRANSITION', async () => {
      const s = await shop.shopper();
      const p = await shop.product();
      const order = await placeOrder(s, [
        { variantId: p.variantId, quantity: 1 },
      ]);

      const skip = await setStatus(order.orderNumber, 'shipped').expect(409);
      expect(skip.body.code).toBe('INVALID_STATUS_TRANSITION');
      expect(skip.body.data.allowed).toEqual(['confirmed', 'cancelled']);

      await setStatus(order.orderNumber, 'cancelled').expect(200);
      const revive = await setStatus(order.orderNumber, 'delivered').expect(
        409,
      );
      expect(revive.body.code).toBe('INVALID_STATUS_TRANSITION');
    });

    it('two admins change the same order at once: exactly one wins', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ stock: 10 });
      const order = await placeOrder(s, [
        { variantId: p.variantId, quantity: 4 },
      ]);
      await setStatus(order.orderNumber, 'confirmed').expect(200);
      await setStatus(order.orderNumber, 'processing').expect(200);

      const [ship, cancel] = await Promise.all([
        setStatus(order.orderNumber, 'shipped'),
        setStatus(order.orderNumber, 'cancelled'),
      ]);
      const statuses = [ship.status, cancel.status].sort();
      expect(statuses).toEqual([200, 409]);

      const final = await t
        .http()
        .get(`/admin/orders/${order.orderNumber}`)
        .set(shop.admin())
        .expect(200);
      // The stock must match whichever one won.
      if (final.body.data.status === 'cancelled') {
        expect(await stockOf(p.variantId)).toBe(10);
      } else {
        expect(final.body.data.status).toBe('shipped');
        expect(await stockOf(p.variantId)).toBe(6);
      }
    });
  });

  describe('cancel and return stock (Step 7)', () => {
    it('a customer cancel returns the stock with ledger entries, exactly once', async () => {
      const s = await shop.shopper();
      const a = await shop.product({ stock: 10 });
      const b = await shop.product({ stock: 5 });
      const order = await placeOrder(s, [
        { variantId: a.variantId, quantity: 3 },
        { variantId: b.variantId, quantity: 2 },
      ]);
      expect(await stockOf(a.variantId)).toBe(7);

      const res = await cancelAsCustomer(s, order.orderNumber).expect(200);
      expect(res.body.data.status).toBe('cancelled');
      // Who and why: only the staff sees that (customer-view.ts).
      const seen = await t
        .http()
        .get(`/admin/orders/${order.orderNumber}`)
        .set(shop.admin());
      expect(seen.body.data.statusHistory.at(-1)).toMatchObject({
        from: 'pending',
        to: 'cancelled',
        byRole: 'user',
        reason: 'changed my mind',
      });
      expect(await stockOf(a.variantId)).toBe(10);
      expect(await stockOf(b.variantId)).toBe(5);

      const returns = await t
        .getModel<any>('InventoryMovement')
        .find({ type: 'return', refId: order.orderNumber })
        .lean();
      expect(returns).toHaveLength(2);
      const forA = returns.find((m: any) => String(m.variant) === a.variantId);
      expect(forA).toMatchObject({ quantity: 3, balanceAfter: 10 });

      // Cancelling again: refused, and stock is NOT returned twice.
      const again = await cancelAsCustomer(s, order.orderNumber).expect(409);
      expect(again.body.code).toBe('ORDER_NOT_CANCELLABLE');
      expect(await stockOf(a.variantId)).toBe(10);
    });

    it('5 parallel cancels return the stock only once', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ stock: 10 });
      const order = await placeOrder(s, [
        { variantId: p.variantId, quantity: 4 },
      ]);
      const results = await Promise.all(
        Array.from({ length: 5 }, () => cancelAsCustomer(s, order.orderNumber)),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await stockOf(p.variantId)).toBe(10);
    });

    it('a customer cannot cancel once processing; an admin can', async () => {
      const s = await shop.shopper();
      const p = await shop.product({ stock: 10 });
      const order = await placeOrder(s, [
        { variantId: p.variantId, quantity: 2 },
      ]);
      await setStatus(order.orderNumber, 'confirmed').expect(200);
      await setStatus(order.orderNumber, 'processing').expect(200);

      const res = await cancelAsCustomer(s, order.orderNumber).expect(409);
      expect(res.body.code).toBe('ORDER_NOT_CANCELLABLE');
      expect(await stockOf(p.variantId)).toBe(8);

      await setStatus(
        order.orderNumber,
        'cancelled',
        'out of packaging',
      ).expect(200);
      expect(await stockOf(p.variantId)).toBe(10);
    });

    it('a shipped order cannot be cancelled (it would be a return)', async () => {
      const s = await shop.shopper();
      const p = await shop.product();
      const order = await placeOrder(s, [
        { variantId: p.variantId, quantity: 1 },
      ]);
      for (const status of ['confirmed', 'processing', 'shipped']) {
        await setStatus(order.orderNumber, status).expect(200);
      }
      await setStatus(order.orderNumber, 'cancelled').expect(409);
    });
  });

  it('an unknown order number is a 404', async () => {
    const s = await shop.shopper();
    await t
      .http()
      .get(`/orders/ORD-2026-${new Types.ObjectId().toString().slice(0, 6)}`)
      .set(bearer(s.token))
      .expect(404);
  });
});
