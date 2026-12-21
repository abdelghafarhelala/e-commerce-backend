import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { drainQueues, fakeEmails } from './utils/jobs';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, shopperSignUp, validAddress } from './utils/users';

/**
 * Phase 10, Step 2: the smoke test. One shopper does what a real shopper
 * does, in order, through HTTP only: no writing to the database, no calling
 * services. Every part is tested on its own elsewhere; bugs like to live
 * BETWEEN the parts, and only a walk through all of them finds those.
 *
 * Two things stand in for the outside world, as everywhere in our tests:
 * the payment provider (we sign its webhook, like Paymob would) and the
 * worker (we run the outbox relay and the queues, like it would).
 */
describe('A shopper from sign-up to review (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
    fakeEmails(t.app).reset();
  });
  afterAll(() => t.close());

  /** What the worker process does in real life. */
  const runWorker = async () => {
    await t.app.get(OutboxRelayService).relayPending();
    await drainQueues(t.app);
  };

  it('signs up, buys with a coupon, pays by card, receives the order and reviews it', async () => {
    // ---- The shop: an admin sets up a category, 2 products and a coupon.
    const admin = await t.loginAsAdmin();
    const as = (token: string) => bearer(token);
    const category = await t.createCategory(admin, 'Kitchen');
    const makeProduct = async (name: string, price: number) => {
      const res = await t
        .http()
        .post('/products')
        .set(as(admin))
        .send({ name, category, status: 'published', price, stock: 10 })
        .expect(201);
      return {
        id: res.body.data.id as string,
        slug: res.body.data.slug as string,
        variantId: res.body.data.variants[0].id as string,
      };
    };
    const mug = await makeProduct('Blue Mug', 30000); // 300 EGP
    const plate = await makeProduct('White Plate', 25000); // 250 EGP
    await t
      .http()
      .post('/admin/coupons')
      .set(as(admin))
      .send({ code: 'WELCOME10', type: 'percent', value: 10 })
      .expect(201);

    // ---- 1. Sign up, and confirm the email from the link in the inbox.
    const me = shopperSignUp();
    await t.http().post('/auth/register').send(me).expect(201);
    await runWorker();
    const mail = fakeEmails(t.app).sent.find(
      (e) => e.to === me.email && e.subject === 'Confirm your email',
    );
    const link = mail?.text.match(/verify-email\?token=(\S+)/)?.[1];
    expect(link).toBeTruthy();
    await t.http().post('/auth/verify-email').send({ token: link }).expect(200);

    // ---- 2. Log in.
    const login = await t
      .http()
      .post('/auth/login')
      .send({ email: me.email, password: me.password })
      .expect(200);
    const token = login.body.data.accessToken as string;

    // ---- 3. Browse: the products are in the store.
    const list = await t.http().get('/store/products').expect(200);
    const names = (list.body.data as { name: string }[]).map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(['Blue Mug', 'White Plate']));
    await t.http().get(`/store/products/${mug.slug}`).expect(200);

    // ---- 4. Cart: 2 mugs and 1 plate = 850 EGP.
    for (const [variantId, quantity] of [
      [mug.variantId, 2],
      [plate.variantId, 1],
    ] as const) {
      await t
        .http()
        .post('/cart/items')
        .set(as(token))
        .send({ variantId, quantity })
        .expect(201);
    }
    const cart = await t.http().get('/cart').set(as(token)).expect(200);
    expect(cart.body.data.subtotal).toBe(85000);

    // ---- 5. Coupon preview: 10 % off 850 = 85, then 765 + 50 shipping
    //         (under the 1,000 EGP free-shipping threshold) = 815 EGP.
    const preview = await t
      .http()
      .post('/cart/coupon/preview')
      .set(as(token))
      .send({ code: 'welcome10' })
      .expect(200);
    expect(preview.body.data).toMatchObject({
      couponDiscount: 8500,
      shippingFee: 5000,
      total: 81500,
    });

    // ---- 6. An address, then checkout by card with the total we were shown.
    const address = await t
      .http()
      .post('/addresses')
      .set(as(token))
      .send(validAddress())
      .expect(201);
    const placed = await t
      .http()
      .post('/checkout')
      .set(as(token))
      .set('Idempotency-Key', 'journey-1')
      .send({
        addressId: address.body.data.id,
        paymentMethod: 'card',
        couponCode: 'WELCOME10',
        expectedTotal: preview.body.data.total,
      })
      .expect(201);
    const order = placed.body.data;
    expect(order).toMatchObject({
      status: 'awaiting_payment',
      total: 81500,
      couponDiscount: 8500,
    });
    expect(order.payment.checkoutUrl).toBeTruthy();

    // ---- 7. The provider says "paid" (a signed webhook).
    const pay = paymentHelpers(t, shopHelpers(t));
    await pay
      .deliver({
        providerRef: order.payment.providerRef,
        status: 'succeeded',
        amount: order.total,
      })
      .expect(200);
    await runWorker();
    const paid = await t
      .http()
      .get(`/orders/${order.orderNumber}`)
      .set(as(token))
      .expect(200);
    expect(paid.body.data).toMatchObject({
      status: 'pending',
      paymentStatus: 'paid',
    });

    // ---- 8. The shop confirms, prepares, ships and delivers.
    for (const status of ['confirmed', 'processing', 'shipped', 'delivered']) {
      await t
        .http()
        .patch(`/admin/orders/${order.orderNumber}/status`)
        .set(as(admin))
        .send({ status })
        .expect(200);
    }
    const mine = await t.http().get('/orders').set(as(token)).expect(200);
    expect(mine.body.data[0]).toMatchObject({
      orderNumber: order.orderNumber,
      status: 'delivered',
    });

    // ---- 9. Stock went down by what was bought.
    for (const [product, left] of [
      [mug, 8],
      [plate, 9],
    ] as const) {
      const res = await t
        .http()
        .get(`/products/${product.id}`)
        .set(as(admin))
        .expect(200);
      expect(res.body.data.variants[0].stock).toBe(left);
    }

    // ---- 10. Review the mug: the product page shows the new rating.
    await t
      .http()
      .post(`/products/${mug.id}/reviews`)
      .set(as(token))
      .send({ rating: 5, title: 'Lovely mug' })
      .expect(201);
    const page = await t.http().get(`/store/products/${mug.slug}`).expect(200);
    expect(page.body.data).toMatchObject({ ratingAverage: 5, ratingCount: 1 });
    const reviews = await t
      .http()
      .get(`/store/products/${mug.slug}/reviews`)
      .expect(200);
    expect(reviews.body.data[0]).toMatchObject({
      rating: 5,
      title: 'Lovely mug',
      authorName: me.name,
    });

    // ---- 11. The coupon counted one use.
    const coupons = await t
      .http()
      .get('/admin/coupons')
      .set(as(admin))
      .expect(200);
    expect(coupons.body.data[0]).toMatchObject({
      code: 'WELCOME10',
      usedCount: 1,
    });
  });
});
