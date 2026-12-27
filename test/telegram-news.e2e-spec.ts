import './utils/telegram';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import {
  STAFF_NOTIFIERS,
  type StaffNotifier,
} from '../src/staff-news/staff-notifier';
import { TelegramClient } from '../src/staff-news/telegram.client';
import { drainQueues, fakeEmails } from './utils/jobs';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** What the staff must act on, as a message on the phone. */
describe('News on Telegram (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let send: jest.SpyInstance<Promise<void>, [string]>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    fakeEmails(t.app).reset();
    send = jest.spyOn(TelegramClient.prototype, 'send').mockResolvedValue();
    shop = shopHelpers(t);
    await shop.init();
  });
  afterEach(() => jest.restoreAllMocks());

  const relay = async () => {
    await t.app.get(OutboxRelayService).relayPending();
    await drainQueues(t.app);
  };
  const told = () => send.mock.calls.map(([text]) => text);
  const emails = (words: string) =>
    fakeEmails(t.app).sent.filter(
      ({ to, subject }) =>
        to === 'alerts@shop.test' && subject.startsWith(words),
    );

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

  it('a new order: Telegram and email, with nothing about her', async () => {
    const order = await cashOrder();
    await relay();
    expect(told()).toHaveLength(1);
    expect(told()[0]).toMatch(/^New order: 250\.00 EGP, Cairo \(ORD-/);
    expect(told()[0]).toContain('2 x Pajamas');
    expect(told()[0]).toContain(
      `https://admin.shop.test/orders/${order.orderNumber}`,
    );
    const { fullName, phone, street } = order.shippingAddress;
    for (const secret of [fullName, phone, street].filter(Boolean)) {
      expect(told()[0]).not.toContain(secret);
    }
    expect(emails('New order')).toHaveLength(1);
  });

  it('Telegram is down for a moment: the email comes, the message later, each once', async () => {
    send.mockRejectedValueOnce(new Error('telegram answered 502'));
    await cashOrder();
    await relay();
    expect(told()).toHaveLength(2);
    expect(emails('New order')).toHaveLength(1);
  });

  it('another way fails, so the job runs again: still one message', async () => {
    const notifiers = t.app.get<StaffNotifier[]>(STAFF_NOTIFIERS);
    const tell = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(undefined);
    notifiers.push({ tell });
    try {
      await cashOrder();
      await relay();
    } finally {
      notifiers.pop();
    }
    expect(tell).toHaveBeenCalledTimes(2);
    expect(told()).toHaveLength(1);
  });

  it('she cancels what she paid: money must go back', async () => {
    const pay = paymentHelpers(t, shop);
    const { s, order, providerRef } = await pay.cardOrder({ price: 10000 });
    await pay
      .deliver({ providerRef, status: 'succeeded', amount: order.total })
      .expect(200);
    await relay();
    await t
      .http()
      .post(`/orders/${order.orderNumber}/cancel`)
      .set(bearer(s.token))
      .send({})
      .expect(200);
    await relay();
    expect(told().map((text) => text.split('\n')[0])).toEqual([
      expect.stringMatching(/^New order/),
      `Refund needed: ${order.orderNumber}`,
    ]);
    expect(emails('Refund needed')).toHaveLength(1);
  });
});
