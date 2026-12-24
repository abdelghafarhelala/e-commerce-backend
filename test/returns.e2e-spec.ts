import { Types } from 'mongoose';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { drainQueues, fakeEmails } from './utils/jobs';
import { useStarterLists } from './utils/lists';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, validAddress } from './utils/users';

/** Website, Step 13: exchanges and returns. */
describe('Exchanges and returns (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let pay: ReturnType<typeof paymentHelpers>;
  /** 10 of each. The big one costs more. */
  let v: { small: string; medium: string; big: string };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    pay = paymentHelpers(t, shop);
    pay.provider.refunds.clear();
    fakeEmails(t.app).reset();
    await useStarterLists(t);
    const category = await t.getModel<any>('Category').findOne().lean();
    const res = await t
      .http()
      .post('/products')
      .set(shop.admin())
      .send({
        name: 'Bear Pajamas',
        nameAr: 'بيجامة دبدوب',
        category: String(category._id),
        status: 'published',
        variants: [
          // On purpose not in order: she sees them from small to big.
          { price: 10000, stock: 10, sizeKey: '9-12m' },
          { price: 10000, stock: 10, sizeKey: '6-9m' },
          { price: 12000, stock: 10, sizeKey: '2-3y' },
        ],
      })
      .expect(201);
    const id = (key: string) =>
      res.body.data.variants.find((one: any) => one.sizeKey === key).id;
    v = { small: id('6-9m'), medium: id('9-12m'), big: id('2-3y') };
  });

  // ---------------------------------------------------------------- helpers
  const setStatus = (orderNumber: string, ...statuses: string[]) =>
    statuses.reduce<Promise<unknown>>(
      (before, status) =>
        before.then(() =>
          t
            .http()
            .patch(`/admin/orders/${orderNumber}/status`)
            .set(shop.admin())
            .send({ status })
            .expect(200),
        ),
      Promise.resolve(),
    );
  const TO_HER_DOOR = ['confirmed', 'processing', 'shipped', 'delivered'];

  /** A guest's cash order that arrived. Delivery costs 50 EGP. */
  async function arrived(
    lines: [variantId: string, quantity: number][] = [[v.small, 1]],
    body: object = {},
  ) {
    let cartToken = '';
    let subtotal = 0;
    for (const [variantId, quantity] of lines) {
      const res = await t
        .http()
        .post('/cart/items')
        .set(cartToken ? { 'X-Cart-Token': cartToken } : {})
        .send({ variantId, quantity })
        .expect(201);
      cartToken ||= res.body.data.cartToken;
      subtotal = res.body.data.subtotal;
    }
    const res = await t
      .http()
      .post('/checkout/guest')
      .set('X-Cart-Token', cartToken)
      .set('Idempotency-Key', new Types.ObjectId().toString())
      .send({
        address: validAddress(),
        email: 'mona@example.com',
        paymentMethod: 'cod',
        expectedTotal: subtotal + 5000,
        ...body,
      })
      .expect(201);
    const order = res.body.data as {
      orderNumber: string;
      accessToken: string;
      total: number;
    };
    await setStatus(order.orderNumber, ...TO_HER_DOOR);
    const key = { 'X-Order-Token': order.accessToken };
    return {
      ...order,
      about: async () =>
        (
          await t
            .http()
            .get('/guest-orders/current/returns')
            .set(key)
            .expect(200)
        ).body.data,
      ask: (change: object = {}) =>
        t
          .http()
          .post('/guest-orders/current/returns')
          .set(key)
          .send({
            variantId: lines[0][0],
            quantity: 1,
            kind: 'refund',
            reason: 'changed_mind',
            ...change,
          }),
      cancel: (returnNumber: string) =>
        t
          .http()
          .post(`/guest-orders/current/returns/${returnNumber}/cancel`)
          .set(key),
    };
  }
  const desk = (returnNumber: string, action: string, body: object = {}) =>
    t
      .http()
      .post(`/admin/returns/${returnNumber}/${action}`)
      .set(shop.admin())
      .send(body);
  const stockOf = async (id: string) =>
    (await t.getModel<any>('ProductVariant').findById(id).lean()).stock;
  const orderOf = (orderNumber: string) =>
    t.getModel<any>('Order').findOne({ orderNumber }).lean();
  const daysAgo = async (orderNumber: string, days: number) =>
    t.getModel<any>('Order').updateOne(
      { orderNumber, 'statusHistory.to': 'delivered' },
      {
        $set: {
          'statusHistory.$.at': new Date(Date.now() - days * 86_400_000),
        },
      },
    );
  async function letters() {
    await t.app.get(OutboxRelayService).relayPending();
    await drainQueues(t.app);
    return fakeEmails(t.app).sent;
  }

  // ------------------------------------------------------------------- tests
  describe('what she can ask for', () => {
    it('the other sizes at the same price that we have, from small to big', async () => {
      const order = await arrived();
      const { items, until, faultUntil, returnShipping, requests } =
        await order.about();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        variant: v.small,
        left: 1,
        refunds: [10000],
      });
      // Not the big one: it costs more. And nobody learns our stock.
      expect(
        items[0].options.map((o: any) => [o.variant, o.size.nameAr]),
      ).toEqual([
        [v.small, '6-9 شهور'],
        [v.medium, '9-12 شهر'],
      ]);
      expect(JSON.stringify(items)).not.toContain('stock');
      const days = (date: string) =>
        Math.round((Date.parse(date) - Date.now()) / 86_400_000);
      expect([days(until), days(faultUntil)]).toEqual([14, 30]);
      expect(returnShipping).toBe('customer');
      expect(requests).toEqual([]);
    });

    it('nothing before it arrives', async () => {
      const s = await shop.shopper();
      await shop.addToCart(s.token, v.small);
      const res = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 15000 })
        .expect(201);
      const path = `/orders/${res.body.data.orderNumber}/returns`;
      const about = await t.http().get(path).set(bearer(s.token)).expect(200);
      expect(about.body.data).toMatchObject({ until: null, faultUntil: null });
      const asked = await t
        .http()
        .post(path)
        .set(bearer(s.token))
        .send({
          variantId: v.small,
          quantity: 1,
          kind: 'refund',
          reason: 'broken',
        })
        .expect(409);
      expect(asked.body.code).toBe('RETURN_NOT_POSSIBLE');
    });

    it('14 days, or 30 when it is our mistake', async () => {
      const order = await arrived([[v.small, 2]]);
      await daysAgo(order.orderNumber, 15);
      expect((await order.ask().expect(409)).body.code).toBe('RETURN_TOO_LATE');
      await order.ask({ reason: 'broken' }).expect(201);
      await daysAgo(order.orderNumber, 31);
      await order.ask({ reason: 'broken' }).expect(409);
    });

    it('the days of her governorate, when the owner set them', async () => {
      const { governorate } = validAddress() as any;
      await t
        .http()
        .put('/admin/delivery')
        .set(shop.admin())
        .send({
          places: [
            {
              governorate,
              fee: 5000,
              minDays: null,
              maxDays: null,
              returnDays: 3,
              isActive: true,
            },
          ],
        })
        .expect(200);
      const order = await arrived();
      await daysAgo(order.orderNumber, 4);
      await order.ask().expect(409);
    });

    it('only what is in her order, and only once', async () => {
      const order = await arrived([[v.small, 2]]);
      await order.ask({ variantId: v.medium }).expect(404);
      await order.ask({ quantity: 3 }).expect(409);
      await order.ask({ quantity: 0 }).expect(400);
      await order.ask({ reason: 'because' }).expect(400);
      // Five quick taps for two pieces.
      const taps = await Promise.all([1, 2, 3, 4, 5].map(() => order.ask()));
      expect(taps.filter(({ status }) => status === 201)).toHaveLength(2);
      expect((await order.about()).items[0]).toMatchObject({
        left: 0,
        refunds: [],
      });
    });

    it('takes it back until we answered; then the pieces are free again', async () => {
      const order = await arrived();
      const first = (await order.ask().expect(201)).body.data;
      await order.cancel(first.returnNumber).expect(200);
      const second = (await order.ask().expect(201)).body.data;
      await desk(second.returnNumber, 'approve').expect(200);
      const late = await order.cancel(second.returnNumber).expect(409);
      expect(late.body.code).toBe('RETURN_STATUS_CHANGED');
      await order.cancel('RET-2026-999999').expect(404);
    });

    it("nobody else's order, and not without the key", async () => {
      const mine = await arrived();
      const other = await arrived([[v.medium, 1]]);
      const { returnNumber } = (await mine.ask().expect(201)).body.data;
      await other.cancel(returnNumber).expect(404);
      await t.http().get('/guest-orders/current/returns').expect(404);
      const s = await shop.shopper();
      const path = `/orders/${mine.orderNumber}/returns`;
      await t.http().get(path).set(bearer(s.token)).expect(404);
      await t.http().post(path).set(bearer(s.token)).send({}).expect(400);
      await t.http().get('/admin/returns').set(bearer(s.token)).expect(403);
    });
  });

  describe('an exchange', () => {
    const exchange = () => ({
      kind: 'exchange',
      reason: 'too_small',
      wantedVariantId: v.medium,
    });

    it('the new piece leaves with our yes, the old one comes back at the end', async () => {
      const order = await arrived(); // 9 small ones left
      const asked = (await order.ask(exchange()).expect(201)).body.data;
      expect(asked).toMatchObject({
        status: 'requested',
        wanted: { variant: v.medium, size: { nameAr: '9-12 شهر' } },
        shippingPaidBy: 'customer',
        refund: { amount: 0, status: 'none' },
      });
      expect(await stockOf(v.medium)).toBe(10);
      await desk(asked.returnNumber, 'approve').expect(200);
      expect(await stockOf(v.medium)).toBe(9);
      expect(await stockOf(v.small)).toBe(9);
      const res = await desk(asked.returnNumber, 'receive', {
        restock: true,
      }).expect(200);
      expect(res.body.data).toMatchObject({
        status: 'received',
        restocked: true,
        refund: { status: 'none' },
      });
      expect(await stockOf(v.small)).toBe(10);
      expect((await orderOf(order.orderNumber)).status).toBe('delivered');
      const moves = await t
        .getModel<any>('InventoryMovement')
        .find({ refType: 'return' })
        .sort({ createdAt: 1 })
        .lean();
      expect(moves.map((m: any) => [m.type, m.quantity, m.refId])).toEqual([
        ['sale', -1, asked.returnNumber],
        ['return', 1, asked.returnNumber],
      ]);
    });

    it('two admins say yes at once: one piece leaves', async () => {
      const order = await arrived();
      const { returnNumber } = (await order.ask(exchange())).body.data;
      const both = await Promise.all([
        desk(returnNumber, 'approve'),
        desk(returnNumber, 'approve'),
      ]);
      expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
      expect(await stockOf(v.medium)).toBe(9);
    });

    it('sold out before our yes: still a question, nothing changed', async () => {
      const order = await arrived();
      const { returnNumber } = (await order.ask(exchange())).body.data;
      await t
        .getModel<any>('ProductVariant')
        .updateOne({ _id: v.medium }, { stock: 0 });
      const res = await desk(returnNumber, 'approve').expect(409);
      expect(res.body.code).toBe('OUT_OF_STOCK');
      expect((await order.about()).requests[0].status).toBe('requested');
    });

    it('no after a yes: the new piece goes back to the stock', async () => {
      const order = await arrived();
      const { returnNumber } = (await order.ask(exchange())).body.data;
      await desk(returnNumber, 'approve').expect(200);
      await desk(returnNumber, 'reject').expect(400); // she must know why
      await desk(returnNumber, 'reject', { answer: 'اتلبست واتغسلت' }).expect(
        200,
      );
      expect(await stockOf(v.medium)).toBe(10);
      expect((await order.about()).requests[0]).toMatchObject({
        status: 'rejected',
        answer: 'اتلبست واتغسلت',
      });
    });

    it('another price, another product, or the same piece: no', async () => {
      const order = await arrived();
      const other = await shop.product();
      for (const wantedVariantId of [v.big, other.variantId, v.small]) {
        const res = await order.ask({ ...exchange(), wantedVariantId });
        expect([res.status, res.body.code]).toEqual([
          409,
          'EXCHANGE_NOT_POSSIBLE',
        ]);
      }
      await order
        .ask({ ...exchange(), wantedVariantId: undefined })
        .expect(400);
      // Hers is broken: a good one of the same.
      const res = await order
        .ask({ ...exchange(), reason: 'broken', wantedVariantId: v.small })
        .expect(201);
      expect(res.body.data.shippingPaidBy).toBe('shop');
    });
  });

  describe('money back, paid in cash', () => {
    it('one of two: its price; a person gives it; the order stays', async () => {
      const order = await arrived([
        [v.small, 1],
        [v.big, 1],
      ]);
      const { returnNumber, refund } = (await order.ask().expect(201)).body
        .data;
      expect(refund).toMatchObject({ amount: 10000, status: 'none' });
      await desk(returnNumber, 'money-given').expect(409);
      await desk(returnNumber, 'approve').expect(200);
      const here = await desk(returnNumber, 'receive', { restock: false });
      expect(here.body.data).toMatchObject({
        restocked: false,
        refund: { amount: 10000, status: 'pending', via: 'cash' },
      });
      expect(await stockOf(v.small)).toBe(9); // broken: not for sale
      await desk(returnNumber, 'refund').expect(409); // that is for cards
      const twice = await Promise.all([
        desk(returnNumber, 'money-given'),
        desk(returnNumber, 'money-given'),
      ]);
      expect(twice.map(({ status }) => status).sort()).toEqual([200, 409]);
      expect((await order.about()).requests[0].refund.status).toBe('done');
      expect((await orderOf(order.orderNumber)).status).toBe('delivered');
      expect(pay.provider.refunds.size).toBe(0);
    });

    it('all of it broken: the delivery too, and the order is "returned"', async () => {
      const order = await arrived();
      const { returnNumber, refund } = (
        await order.ask({ reason: 'broken' }).expect(201)
      ).body.data;
      expect(refund.amount).toBe(15000);
      await desk(returnNumber, 'approve').expect(200);
      await desk(returnNumber, 'receive', { restock: false }).expect(200);
      const saved = await orderOf(order.orderNumber);
      expect(saved.status).toBe('returned');
      expect(saved.statusHistory.at(-1)).toMatchObject({
        from: 'delivered',
        to: 'returned',
      });
    });

    it('a coupon: only what she really paid', async () => {
      await t
        .http()
        .post('/admin/coupons')
        .set(shop.admin())
        .send({
          code: 'TEN',
          type: 'percent',
          value: 10,
        })
        .expect(201);
      const order = await arrived([[v.small, 1]], {
        couponCode: 'TEN',
        expectedTotal: 14000,
      });
      const { refund } = (await order.ask().expect(201)).body.data;
      expect(refund.amount).toBe(9000);
    });
  });

  describe('money back, paid by card', () => {
    /** Two pieces of 100 EGP, delivery 50, paid and delivered. */
    async function paid() {
      const o = await pay.cardOrder({ quantity: 2 });
      await pay
        .deliver({
          providerRef: o.providerRef,
          status: 'succeeded',
          amount: o.order.total,
        })
        .expect(200);
      await setStatus(o.order.orderNumber, ...TO_HER_DOOR);
      const ask = async (change: object = {}) =>
        (
          await t
            .http()
            .post(`/orders/${o.order.orderNumber}/returns`)
            .set(bearer(o.s.token))
            .send({
              variantId: o.p.variantId,
              quantity: 1,
              kind: 'refund',
              reason: 'broken',
              ...change,
            })
            .expect(201)
        ).body.data.returnNumber as string;
      const refunded = (amount: number, refundId?: string) =>
        pay.deliver({
          providerRef: o.providerRef,
          status: 'refunded',
          amount,
          ...(refundId && { refundId }),
        });
      return { ...o, ask, refunded };
    }
    const receive = async (returnNumber: string) => {
      await desk(returnNumber, 'approve').expect(200);
      return desk(returnNumber, 'receive', { restock: true });
    };
    const refundOf = async (returnNumber: string) =>
      (await t.getModel<any>('ReturnRequest').findOne({ returnNumber }).lean())
        .refund;

    it('a part goes back; done only when the payment company says so', async () => {
      const o = await paid();
      const number = await o.ask();
      const res = await receive(number);
      expect(res.body.data.refund).toMatchObject({
        amount: 10000,
        status: 'pending',
        via: 'card',
      });
      expect(pay.provider.refunds.get(`return:${number}`)).toMatchObject({
        amount: 10000,
      });
      // Told twice, as "created" and as "updated".
      const id = `re_return:${number}`;
      await o.refunded(10000, id).expect(200);
      await o.refunded(10000, id).expect(200);
      expect((await refundOf(number)).status).toBe('done');
      // The order itself is still paid: she kept the other piece.
      expect((await pay.order(o.order.orderNumber)).paymentStatus).toBe('paid');
      expect((await pay.payment(o.providerRef)).status).toBe('succeeded');
      const news = (await pay.outbox()).filter(
        (one: any) => one.type === 'return.refunded',
      );
      expect(news).toHaveLength(1);
    });

    it('two parts of the same amount: each its own, then all is refunded', async () => {
      const o = await paid();
      const first = await o.ask();
      const second = await o.ask();
      await receive(first);
      await receive(second);
      // The second one, with the delivery: all was broken.
      expect((await refundOf(second)).amount).toBe(15000);
      await o.refunded(15000, `re_return:${second}`).expect(200);
      expect((await refundOf(first)).status).toBe('pending');
      await o.refunded(10000, `re_return:${first}`).expect(200);
      expect((await refundOf(first)).status).toBe('done');
      const order = await pay.order(o.order.orderNumber);
      expect(order).toMatchObject({
        status: 'returned',
        paymentStatus: 'refunded',
      });
      expect((await pay.payment(o.providerRef)).status).toBe('refunded');
    });

    it('the news is faster than the answer: found by its amount', async () => {
      const o = await paid();
      const number = await o.ask();
      await receive(number);
      await t
        .getModel<any>('ReturnRequest')
        .updateOne(
          { returnNumber: number },
          { $set: { 'refund.providerRefundId': null } },
        );
      await o.refunded(10000, 're_unknown').expect(200);
      expect(await refundOf(number)).toMatchObject({
        status: 'done',
        providerRefundId: 're_unknown',
      });
    });

    it('a strange amount changes nothing, and is flagged', async () => {
      const o = await paid();
      const number = await o.ask();
      await receive(number);
      await o.refunded(777, 're_strange').expect(200);
      expect((await refundOf(number)).status).toBe('pending');
      const flagged = await t
        .getModel<any>('WebhookEvent')
        .countDocuments({ result: 'flagged' });
      expect(flagged).toBe(1);
    });

    it('the payment company does not answer: saved, and asked again', async () => {
      const o = await paid();
      const number = await o.ask();
      pay.provider.failNextRefund();
      const res = await receive(number);
      expect([res.status, res.body.code]).toEqual([
        502,
        'PAYMENT_PROVIDER_UNAVAILABLE',
      ]);
      expect((await refundOf(number)).status).toBe('pending');
      await desk(number, 'refund').expect(200);
      await desk(number, 'refund').expect(200);
      expect(pay.provider.refunds.size).toBe(1);
    });
  });

  describe('the dashboard', () => {
    it('tabs with numbers, and a search by order, name and phone', async () => {
      const order = await arrived([[v.small, 3]]);
      const numbers: string[] = [];
      for (let i = 0; i < 3; i++) {
        numbers.push((await order.ask().expect(201)).body.data.returnNumber);
      }
      await desk(numbers[0], 'reject', { answer: 'لأ' }).expect(200);
      await desk(numbers[1], 'approve').expect(200);
      await desk(numbers[1], 'receive', { restock: true }).expect(200);
      const get = async (path: string) =>
        (
          await t
            .http()
            .get(`/admin/returns${path}`)
            .set(shop.admin())
            .expect(200)
        ).body.data;
      expect(await get('/tab-counts')).toEqual({
        total: 3,
        byTab: { asked: 1, coming: 0, money: 1, done: 0, closed: 1 },
      });
      const found = async (query: string) =>
        (await get(`?${query}`)).map((one: any) => one.returnNumber);
      expect(await found('tab=asked')).toEqual([numbers[2]]);
      expect(await found('tab=money')).toEqual([numbers[1]]);
      const { phone, fullName } = validAddress() as any;
      for (const search of [
        order.orderNumber,
        phone,
        fullName.split(' ')[0],
        numbers[0],
      ]) {
        expect(await found(`search=${encodeURIComponent(search)}`)).toContain(
          numbers[0],
        );
      }
      expect(await found('search=nobody')).toEqual([]);
      expect(await found(`orderNumber=${order.orderNumber}`)).toHaveLength(3);
      await t.http().get('/admin/returns?tab=x').set(shop.admin()).expect(400);
    });

    it('every answer is in the audit log, and she sees nobody of the staff', async () => {
      const order = await arrived();
      const { returnNumber } = (await order.ask().expect(201)).body.data;
      await desk(returnNumber, 'approve').expect(200);
      await desk(returnNumber, 'receive', { restock: true }).expect(200);
      await desk(returnNumber, 'money-given').expect(200);
      const res = await t
        .http()
        .get(`/admin/audit?page=1&group=orders&search=${returnNumber}`)
        .set(shop.admin())
        .expect(200);
      expect(res.body.data.map((line: any) => line.action)).toEqual([
        'return.money_given',
        'return.refund',
        'return.approve',
      ]);
      expect(res.body.data[0].target).toMatchObject({
        name: returnNumber,
        exists: true,
      });
      const text = JSON.stringify(await order.about());
      expect(text).not.toContain('byRole');
      expect(text).not.toContain('"by"');
    });

    it('emails: to us when she asks, to her for each answer', async () => {
      const order = await arrived([[v.small, 2]]);
      const first = (await order.ask().expect(201)).body.data.returnNumber;
      const second = (await order.ask().expect(201)).body.data.returnNumber;
      await desk(first, 'approve').expect(200);
      await desk(first, 'receive', { restock: true }).expect(200);
      await desk(first, 'money-given').expect(200);
      await desk(second, 'reject', { answer: 'فات وقتها' }).expect(200);
      const sent = await letters();
      const hers = sent.filter(({ to }) => to === 'mona@example.com');
      const about = (words: string) =>
        hers.find(({ subject }) => subject.includes(words));
      expect(about('وافقنا على طلب الترجيع')?.text).toContain('بيجامة دبدوب');
      expect(about('بخصوص طلب الترجيع')?.text).toContain('فات وقتها');
      expect(about('فلوسك رجعت')?.text).toContain('100 جنيه');
      expect(about('فلوسك رجعت')?.text).not.toContain('الكارت');
      expect(
        sent.filter(({ subject }) => subject.startsWith('Return asked for')),
      ).toHaveLength(2);
    });
  });
});
