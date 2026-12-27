import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import {
  STAFF_NOTIFIERS,
  type StaffNotifier,
} from '../src/staff-news/staff-notifier';
import { drainQueues, fakeEmails } from './utils/jobs';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';

/** The shop's owner hears about each order that has to be packed. */
describe('News of a new order (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    fakeEmails(t.app).reset();
    shop = shopHelpers(t);
    await shop.init();
  });
  afterEach(() => jest.restoreAllMocks());

  const relay = async () => {
    await t.app.get(OutboxRelayService).relayPending();
    await drainQueues(t.app);
  };
  const news = () =>
    fakeEmails(t.app).sent.filter(({ to }) => to === 'alerts@shop.test');

  async function cashOrder() {
    const s = await shop.shopper();
    const { variantId } = await shop.product({ price: 10000, name: 'Pajamas' });
    await shop.addToCart(s.token, variantId, 2);
    const { body } = await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);
    return body.data;
  }

  it('cash: at once, with what to pack and a link, without her details', async () => {
    const order = await cashOrder();
    await relay();
    expect(news()).toHaveLength(1);
    const [{ subject, text }] = news();
    expect(subject).toContain('250.00 EGP');
    expect(subject).toContain('Cairo');
    expect(subject).toContain(order.orderNumber);
    expect(text).toContain('2 x Pajamas');
    expect(text).toContain(
      `https://admin.shop.test/orders/${order.orderNumber}`,
    );
    const { fullName, phone, street } = order.shippingAddress;
    for (const secret of [fullName, phone, street].filter(Boolean)) {
      expect(subject + text).not.toContain(secret);
    }
    await relay();
    expect(news()).toHaveLength(1);
  });

  it('by card: only when the money is here', async () => {
    const pay = paymentHelpers(t, shop);
    const { order, providerRef } = await pay.cardOrder({ price: 10000 });
    await relay();
    expect(news()).toHaveLength(0);
    await pay
      .deliver({ providerRef, status: 'succeeded', amount: order.total })
      .expect(200);
    await relay();
    expect(news()).toHaveLength(1);
    expect(news()[0].text).toContain('already paid');
  });

  it('one way of telling fails once: the others are told, it is tried again', async () => {
    const notifiers = t.app.get<StaffNotifier[]>(STAFF_NOTIFIERS);
    const telegram = {
      newOrder: jest
        .fn<Promise<void>, []>()
        .mockRejectedValueOnce(new Error('down'))
        .mockResolvedValue(undefined),
    };
    notifiers.unshift(telegram);
    try {
      await cashOrder();
      await relay();
      expect(telegram.newOrder).toHaveBeenCalledTimes(2);
      expect(news()).toHaveLength(1);
    } finally {
      notifiers.shift();
    }
  });
});
