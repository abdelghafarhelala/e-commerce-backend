import { Types } from 'mongoose';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, validAddress } from './utils/users';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { customerEmails, drainQueues, fakeEmails } from './utils/jobs';

/** Website, Step 7: buying without an account. */
describe('Orders without an account (e2e)', () => {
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
  });

  /** A guest's cart with one thing in it: its secret token. */
  async function guestCart(quantity = 1): Promise<string> {
    const res = await t
      .http()
      .post('/cart/items')
      .send({ variantId, quantity })
      .expect(201);
    return res.body.data.cartToken;
  }
  const place = (
    token: string,
    body: Record<string, unknown> = {},
    key = new Types.ObjectId().toString(),
  ) =>
    t
      .http()
      .post('/checkout/guest')
      .set('X-Cart-Token', token)
      .set('Idempotency-Key', key)
      .send({
        address: validAddress(),
        paymentMethod: 'cod',
        expectedTotal: 15000,
        ...body,
      });
  const read = (orderToken: string) =>
    t.http().get('/guest-orders/current').set('X-Order-Token', orderToken);
  const stock = async () =>
    (await t.getModel<any>('ProductVariant').findById(variantId).lean()).stock;
  let last = 0;
  /** Always another mobile. */
  const newPhone = () => `010${String(++last).padStart(8, '0')}`;
  const withPhone = (phone: string) => ({
    address: { ...validAddress(), phone },
  });

  describe('placing one', () => {
    it('name, mobile and address are enough', async () => {
      const token = await guestCart(2);
      const res = await place(token, { expectedTotal: 25000 }).expect(201);
      expect(res.body.data).toMatchObject({
        user: null,
        status: 'pending',
        total: 25000,
        shippingAddress: validAddress(),
        payment: null,
      });
      expect(res.body.data.accessToken).toMatch(/^[\w-]{43}$/);
      expect(res.body.data).not.toHaveProperty('idempotencyKey');
      expect(await stock()).toBe(998);
      const cart = await t.http().get('/cart').set('X-Cart-Token', token);
      expect(cart.body.data.items).toEqual([]);
    });

    it('a tap twice is one order; the second answer has the key too', async () => {
      const token = await guestCart();
      const key = 'the-same-tap';
      const [a, b] = await Promise.all([
        place(token, {}, key),
        place(token, {}, key),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 201]);
      expect(a.body.data.accessToken).toBe(b.body.data.accessToken);
      expect(await stock()).toBe(999);
    });

    it("somebody else's key does not open her order", async () => {
      await place(await guestCart(), {}, 'guessed').expect(201);
      const other = await guestCart();
      const res = await place(other, {}, 'guessed').expect(422);
      expect(JSON.stringify(res.body)).not.toContain('accessToken');
    });

    it.each([
      ['no address', { address: undefined }],
      ['a wrong mobile', withPhone('0123')],
      [
        'an unknown place',
        { address: { ...validAddress(), governorate: 'x' } },
      ],
      ['a wrong email', { email: 'mona@' }],
      [
        'a card without an email: the receipt goes there',
        { paymentMethod: 'card' },
      ],
    ])('refuses %s', async (_, body) => {
      await place(await guestCart(), body).expect(400);
      expect(await stock()).toBe(1000);
    });

    it('no cart, or an unknown one', async () => {
      const none = await t
        .http()
        .post('/checkout/guest')
        .set('Idempotency-Key', 'k')
        .send({
          address: validAddress(),
          paymentMethod: 'cod',
          expectedTotal: 0,
        })
        .expect(400);
      expect(none.body.code).toBe('CART_EMPTY');
      await place('x'.repeat(43)).expect(404);
    });

    it('a confirmation email, only when she gave one', async () => {
      fakeEmails(t.app).reset();
      await place(await guestCart()).expect(201);
      await place(await guestCart(), {
        email: 'Mona@Example.com',
        ...withPhone(newPhone()),
      }).expect(201);
      await t.app.get(OutboxRelayService).relayPending();
      await drainQueues(t.app);
      expect(customerEmails(t.app).map(({ to }) => to)).toEqual([
        'mona@example.com',
      ]);
    });
  });

  describe('her secret link', () => {
    it('opens this order, and no other', async () => {
      const placed = await place(await guestCart()).expect(201);
      const { accessToken, orderNumber } = placed.body.data;
      const res = await read(accessToken).expect(200);
      expect(res.body.data).toMatchObject({ orderNumber, status: 'pending' });
      expect(res.body.data).not.toHaveProperty('accessToken');
    });

    it.each([undefined, '', 'x'.repeat(43), 'null'])(
      'the key %p opens nothing',
      async (key) => {
        await place(await guestCart()).expect(201);
        const s = await shop.shopper(); // orders of accounts have no key
        await shop.addToCart(s.token, variantId);
        await shop
          .checkout(s.token, { addressId: s.addressId, expectedTotal: 15000 })
          .expect(201);
        const req = t.http().get('/guest-orders/current');
        if (key !== undefined) req.set('X-Order-Token', key);
        await req.expect(404);
      },
    );

    it('an account can not read it by its number', async () => {
      const placed = await place(await guestCart()).expect(201);
      const s = await shop.shopper();
      await t
        .http()
        .get(`/orders/${placed.body.data.orderNumber}`)
        .set(bearer(s.token))
        .expect(404);
      const list = await t.http().get('/orders').set(bearer(s.token));
      expect(list.body.data).toEqual([]);
    });

    it('a card: pay, and try again', async () => {
      const placed = await place(await guestCart(), {
        paymentMethod: 'card',
        email: 'mona@example.com',
      }).expect(201);
      const { accessToken, payment } = placed.body.data;
      expect(placed.body.data.status).toBe('awaiting_payment');
      expect(payment.checkoutUrl).toContain('/fake-checkout/');
      const again = await t
        .http()
        .post('/guest-orders/current/pay')
        .set('X-Order-Token', accessToken)
        .set('Idempotency-Key', 'again')
        .expect(201);
      expect(again.body.data.payment.checkoutUrl).toContain('/fake-checkout/');
      await t
        .http()
        .post('/guest-orders/current/pay')
        .set('X-Order-Token', 'x'.repeat(43))
        .set('Idempotency-Key', 'again')
        .expect(404);
    });
  });

  describe('fake orders', () => {
    const cart = () => guestCart();

    it('one mobile: 3 waiting orders, however it is written', async () => {
      await place(await cart(), withPhone('01012345678')).expect(201);
      await place(await cart(), withPhone('+201012345678')).expect(201);
      // One of an account, to the same mobile.
      const s = await shop.shopper();
      await shop.addToCart(s.token, variantId);
      const address = await t
        .http()
        .post('/addresses')
        .set(bearer(s.token))
        .send({ ...validAddress(), phone: '01012345678' })
        .expect(201);
      await shop
        .checkout(s.token, {
          addressId: address.body.data.id,
          expectedTotal: 15000,
        })
        .expect(201);

      const refused = await place(await cart(), withPhone('01012345678'));
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('TOO_MANY_OPEN_ORDERS');
      // How many she has is nobody's business: anyone can type a number.
      expect(refused.body.data ?? null).toBeNull();
      await place(await cart(), withPhone(newPhone())).expect(201);

      await t
        .getModel<any>('Order')
        .updateOne({ user: null }, { status: 'delivered' });
      await place(await cart(), withPhone('01012345678')).expect(201);
    });

    it('one visitor: 20 orders an hour, then 429', async () => {
      for (let i = 0; i < 20; i++) {
        await place(await cart(), withPhone(newPhone())).expect(201);
      }
      const res = await place(await cart(), withPhone(newPhone())).expect(429);
      expect(res.body.code).toBe('TOO_MANY_REQUESTS');
      expect(res.body.data.retryAfter).toBeGreaterThan(0);
    });

    it('one cash order can not empty the shop: 30 pieces', async () => {
      const token = await guestCart(31);
      const res = await place(token, { expectedTotal: 310000 }).expect(409);
      expect(res.body).toMatchObject({
        code: 'GUEST_ORDER_TOO_BIG',
        data: { max: 30 },
      });
      expect(await stock()).toBe(1000);
      // With a card she pays before we pack anything.
      await place(token, {
        expectedTotal: 310000,
        paymentMethod: 'card',
        email: 'mona@example.com',
      }).expect(201);
    });

    it('a "once" coupon: once for each mobile, also in a race', async () => {
      await t
        .http()
        .post('/admin/coupons')
        .set(shop.admin())
        .send({ code: 'ONCE', type: 'fixed', value: 1000, perUserLimit: 1 })
        .expect(201);
      const phone = newPhone();
      const body = {
        ...withPhone(phone),
        couponCode: 'once',
        expectedTotal: 14000,
      };
      const [a, b] = await Promise.all([
        place(await cart(), body),
        place(await cart(), body),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 409]);
      const later = await place(await cart(), body).expect(400);
      expect(later.body.data.reason).toBe('ALREADY_USED');
      // Another mother uses it as well.
      await place(await cart(), { ...body, ...withPhone(newPhone()) }).expect(
        201,
      );
      // Cancelled: she may use it again.
      const { orderNumber } = (a.status === 201 ? a : b).body.data;
      await t
        .http()
        .patch(`/admin/orders/${orderNumber}/status`)
        .set(shop.admin())
        .send({ status: 'cancelled' })
        .expect(200);
      await place(await cart(), body).expect(201);
    });
  });

  describe('in the dashboard', () => {
    it('"guest", with the name and email she gave', async () => {
      const placed = await place(await guestCart(), {
        email: 'mona@example.com',
      }).expect(201);
      const { orderNumber } = placed.body.data;
      const get = (path: string) =>
        t.http().get(path).set(shop.admin()).expect(200);
      expect(
        (await get(`/admin/orders/${orderNumber}`)).body.data.customer,
      ).toEqual({
        id: null,
        name: validAddress().fullName,
        email: 'mona@example.com',
        deleted: false,
        guest: true,
      });
      const list = await get('/admin/orders?search=mona@ex');
      expect(list.body.data).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain(
        placed.body.data.accessToken,
      );
      const byEmail = await get('/admin/orders?email=mona@example.com');
      expect(byEmail.body.data).toHaveLength(1);

      const s = await shop.shopper();
      await shop.addToCart(s.token, variantId);
      await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 15000 })
        .expect(201);
      const guests = await get('/admin/orders?customer=guest');
      expect(guests.body.data).toHaveLength(1);
      const accounts = await get('/admin/orders?customer=account');
      expect(accounts.body.data).toHaveLength(1);
      expect(accounts.body.data[0].user).toBe(s.userId);
    });
  });
});
