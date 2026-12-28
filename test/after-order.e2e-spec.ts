import { Types } from 'mongoose';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { customerEmails, drainQueues, fakeEmails, queueOf } from './utils/jobs';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, validAddress } from './utils/users';

/** Website, Step 8: my orders, finding a guest's order, cancelling, emails. */
describe('After the order (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let variantId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    ({ variantId } = await shop.product({ price: 10000, stock: 1000 }));
    fakeEmails(t.app).reset();
  });

  const phone = '01012345678';
  async function guestOrder(body: Record<string, unknown> = {}) {
    const cart = await t
      .http()
      .post('/cart/items')
      .send({ variantId, quantity: 1 })
      .expect(201);
    const res = await t
      .http()
      .post('/checkout/guest')
      .set('X-Cart-Token', cart.body.data.cartToken)
      .set('Idempotency-Key', new Types.ObjectId().toString())
      .send({
        address: { ...validAddress(), phone },
        paymentMethod: 'cod',
        expectedTotal: 15000,
        ...body,
      })
      .expect(201);
    return res.body.data as { orderNumber: string; accessToken: string };
  }
  async function accountOrder(s: { token: string; addressId: string }) {
    await shop.addToCart(s.token, variantId);
    const res = await shop
      .checkout(s.token, { addressId: s.addressId, expectedTotal: 15000 })
      .expect(201);
    return res.body.data as { orderNumber: string };
  }
  const setStatus = (orderNumber: string, status: string, reason?: string) =>
    t
      .http()
      .patch(`/admin/orders/${orderNumber}/status`)
      .set(shop.admin())
      .send({ status, reason })
      .expect(200);
  const find = (body: object) => t.http().post('/guest-orders/find').send(body);
  const stock = async () =>
    (await t.getModel<any>('ProductVariant').findById(variantId).lean()).stock;
  async function letters() {
    await t.app.get(OutboxRelayService).relayPending();
    await drainQueues(t.app);
    return fakeEmails(t.app).sent;
  }

  describe('my orders', () => {
    it('two groups: on their way, and past', async () => {
      const s = await shop.shopper();
      const waiting = await accountOrder(s);
      const cancelled = await accountOrder(s);
      await setStatus(cancelled.orderNumber, 'cancelled');
      const list = async (query: string) => {
        const res = await t
          .http()
          .get(`/orders${query}`)
          .set(bearer(s.token))
          .expect(200);
        return res.body.data.map((o: any) => o.orderNumber);
      };
      expect(await list('?group=current')).toEqual([waiting.orderNumber]);
      expect(await list('?group=past')).toEqual([cancelled.orderNumber]);
      expect(await list('')).toHaveLength(2);
      await t.http().get('/orders?group=x').set(bearer(s.token)).expect(400);
    });

    it('when each thing happened, but not who of the staff did it, or why', async () => {
      const s = await shop.shopper();
      const { orderNumber } = await accountOrder(s);
      await setStatus(orderNumber, 'confirmed', 'she was rude on the phone');
      for (const path of ['/orders', `/orders/${orderNumber}`]) {
        const res = await t.http().get(path).set(bearer(s.token)).expect(200);
        const text = JSON.stringify(res.body);
        expect(text).toContain('"to":"confirmed"');
        expect(text).not.toContain('rude');
        expect(text).not.toContain('byRole');
      }
    });
  });

  describe('a guest without her link', () => {
    it('number and mobile together, however she writes them', async () => {
      const { orderNumber } = await guestOrder();
      const res = await find({
        orderNumber: ` ${orderNumber.toLowerCase()} `,
        phone: '+201012345678',
      }).expect(200);
      expect(res.body.data).toMatchObject({
        orderNumber,
        status: 'pending',
        total: 15000,
        items: [{ quantity: 1 }],
      });
    });

    it('a weak proof opens less: no name, street, mobile or key', async () => {
      const { orderNumber, accessToken } = await guestOrder({
        email: 'mona@example.com',
      });
      const res = await find({ orderNumber, phone }).expect(200);
      const { governorate, city, street, fullName } = validAddress() as any;
      expect(res.body.data.shippingAddress).toEqual({ governorate, city });
      const text = JSON.stringify(res.body);
      for (const secret of [
        street,
        fullName,
        phone,
        accessToken,
        'mona@example.com',
        'accessToken',
      ]) {
        expect(text).not.toContain(secret);
      }
    });

    it('the same 404 for a wrong mobile, a wrong number, and an account', async () => {
      const { orderNumber } = await guestOrder();
      const s = await shop.shopper();
      const own = await accountOrder(s);
      const answers = await Promise.all([
        find({ orderNumber, phone: '01099999999' }),
        find({ orderNumber: 'ORD-2026-999999', phone }),
        find({
          orderNumber: own.orderNumber,
          phone: (validAddress() as any).phone,
        }),
      ]);
      expect(answers.map(({ status }) => status)).toEqual([404, 404, 404]);
      expect(new Set(answers.map(({ body }) => body.message)).size).toBe(1);
      await find({ orderNumber }).expect(400);
      await find({ orderNumber: { $ne: '' }, phone }).expect(400);
    });

    it('10 wrong numbers for one mobile, then nothing more for an hour', async () => {
      const { orderNumber } = await guestOrder();
      for (let i = 0; i < 10; i++) {
        await find({ orderNumber: `ORD-2025-00000${i}`, phone }).expect(404);
      }
      await find({ orderNumber, phone }).expect(429);
      // Another mother is not stopped by it.
      await find({ orderNumber, phone: '01122222222' }).expect(404);
    });
  });

  describe('a guest cancels, with the key of her link', () => {
    const cancel = (key: string) =>
      t
        .http()
        .post('/guest-orders/current/cancel')
        .set('X-Order-Token', key)
        .send({});

    it('gives the stock back, once', async () => {
      const { accessToken } = await guestOrder();
      const other = await guestOrder();
      expect(await stock()).toBe(998);
      const res = await cancel(accessToken).expect(200);
      expect(res.body.data.status).toBe('cancelled');
      expect(res.body.data).not.toHaveProperty('accessToken');
      expect((await cancel(accessToken).expect(409)).body.code).toBe(
        'ORDER_NOT_CANCELLABLE',
      );
      expect(await stock()).toBe(999);
      const still = await t
        .http()
        .get('/guest-orders/current')
        .set('X-Order-Token', other.accessToken);
      expect(still.body.data.status).toBe('pending');
    });

    it('not any more once we pack it; never without the right key', async () => {
      const { accessToken, orderNumber } = await guestOrder();
      await cancel('x'.repeat(43)).expect(404);
      await t.http().post('/guest-orders/current/cancel').send({}).expect(404);
      await setStatus(orderNumber, 'confirmed');
      await setStatus(orderNumber, 'processing');
      await cancel(accessToken).expect(409);
      expect(await stock()).toBe(999);
    });
  });

  describe('emails', () => {
    it("a guest's has her link; no job in the queue has it", async () => {
      const { accessToken, orderNumber } = await guestOrder({
        email: 'mona@example.com',
      });
      await letters();
      const [first] = customerEmails(t.app);
      expect(first.text).toContain(
        `http://localhost:3000/order#k=${accessToken}`,
      );
      await setStatus(orderNumber, 'confirmed');
      await setStatus(orderNumber, 'processing');
      await setStatus(orderNumber, 'shipped');
      await letters();
      const sent = customerEmails(t.app);
      expect(sent).toHaveLength(2);
      expect(sent[1].subject).toContain('طلبك في الطريق');
      expect(sent[1].text).toContain('150 جنيه كاش');
      expect(sent[1].text).toContain(accessToken);
      const jobs = await queueOf(t.app, 'emails').getJobs();
      expect(jobs.length).toBeGreaterThan(0);
      expect(JSON.stringify(jobs.map(({ data }) => data))).not.toContain(
        accessToken,
      );
    });

    it("an account's opens the order after the login", async () => {
      const s = await shop.shopper();
      const { orderNumber } = await accountOrder(s);
      await letters();
      // Only hers: the staff's email about the same order may come first.
      const mail = customerEmails(t.app).find(({ subject }) =>
        subject.includes(orderNumber),
      );
      expect(mail?.text).toContain(
        `http://localhost:3000/order?order=${orderNumber}`,
      );
    });

    it('she cancels what she paid: the staff hears that money must go back', async () => {
      const pay = paymentHelpers(t, shop);
      const { s, order, providerRef } = await pay.cardOrder({ price: 10000 });
      await pay
        .deliver({ providerRef, status: 'succeeded', amount: order.total })
        .expect(200);
      await t
        .http()
        .post(`/orders/${order.orderNumber}/cancel`)
        .set(bearer(s.token))
        .send({})
        .expect(200);
      const needed = (await letters()).filter(
        ({ subject }) => subject === `Refund needed: ${order.orderNumber}`,
      );
      expect(needed.length).toBeGreaterThan(0);
      expect(needed.map(({ to }) => to)).not.toContain(s.email);
    });
  });
});
