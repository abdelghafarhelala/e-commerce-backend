import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { EVENTS_QUEUE } from '../src/jobs/queues';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { drainQueues, customerEmails, fakeEmails, queueOf } from './utils/jobs';

/**
 * Phase 5, Step 3: Phase 4 wrote outbox rows in the same transaction as the
 * change. The relay delivers them to the queue: at least once, never lost.
 */
describe('Outbox relay (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let pay: ReturnType<typeof paymentHelpers>;
  let relay: OutboxRelayService;

  beforeAll(async () => {
    t = await createTestApp();
    shop = shopHelpers(t);
    pay = paymentHelpers(t, shop);
    relay = t.app.get(OutboxRelayService);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    await shop.init();
    fakeEmails(t.app).reset();
  });

  const rows = () => t.getModel<any>('OutboxMessage').find().lean();

  async function codOrder() {
    const s = await shop.shopper();
    const p = await shop.product({ price: 20000 });
    await shop.addToCart(s.token, p.variantId, 1);
    const expectedTotal = await shop.shownTotal(s.token);
    const res = await shop
      .checkout(s.token, { addressId: s.addressId, expectedTotal })
      .expect(201);
    return { s, order: res.body.data };
  }

  it('a COD order: checkout writes order.placed, the relay delivers it, the customer gets a confirmation', async () => {
    const { s, order } = await codOrder();
    expect(await rows()).toEqual([
      expect.objectContaining({ type: 'order.placed', status: 'pending' }),
    ]);

    expect(await relay.relayPending()).toBe(1);
    await drainQueues(t.app);

    expect((await rows())[0]).toMatchObject({ status: 'sent' });
    const sent = customerEmails(t.app);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: s.email });
    expect(sent[0].subject).toMatch(
      new RegExp(`^طلبك وصلنا: .*${order.orderNumber}`),
    );
  });

  it('a paid card order gets a payment receipt (and no "confirmed" email before paying)', async () => {
    const { s, order, providerRef } = await pay.cardOrder({ price: 10000 });
    await pay
      .deliver({ providerRef, status: 'succeeded', amount: order.total })
      .expect(200);

    expect(await relay.relayPending()).toBe(2); // order.placed + order.paid
    await drainQueues(t.app);

    const sent = customerEmails(t.app);
    expect(sent.map((e) => e.to)).toEqual([s.email]);
    expect(sent[0].subject).toMatch(
      new RegExp(`^الدفع تم: .*${order.orderNumber}`),
    );
  });

  it('running the relay again sends nothing twice', async () => {
    await codOrder();
    await relay.relayPending();
    await drainQueues(t.app);
    expect(await relay.relayPending()).toBe(0);
    await drainQueues(t.app);
    expect(customerEmails(t.app)).toHaveLength(1);
  });

  it('crash after queueing but before marking "sent": the lease expires, the row is retried, BullMQ keeps ONE job', async () => {
    await codOrder();
    const [row] = await rows();
    // What a relay that died mid-way leaves behind: the job is in the queue,
    // the row is still "processing" with an expired lease.
    await queueOf(t.app, EVENTS_QUEUE).add(row.type, row.payload, {
      jobId: `outbox_${String(row._id)}`,
    });
    await t
      .getModel('OutboxMessage')
      .updateOne(
        { _id: row._id },
        { status: 'processing', lockedUntil: new Date(Date.now() - 1000) },
      );

    expect(await relay.relayPending()).toBe(1); // recovered and re-sent
    await drainQueues(t.app);

    expect((await rows())[0]).toMatchObject({ status: 'sent' });
    expect(customerEmails(t.app)).toHaveLength(1);
  });

  it('a row another relay is working on (lease still valid) is left alone', async () => {
    await codOrder();
    await t
      .getModel('OutboxMessage')
      .updateMany(
        {},
        { status: 'processing', lockedUntil: new Date(Date.now() + 60_000) },
      );
    expect(await relay.relayPending()).toBe(0);
  });

  it('two relays at the same time never take the same row', async () => {
    const outbox = t.getModel('OutboxMessage');
    await outbox.insertMany(
      Array.from({ length: 30 }, (_, i) => ({
        type: 'order.placed',
        payload: { orderNumber: `ORD-X-${i}` },
      })),
    );
    const events = queueOf(t.app, EVENTS_QUEUE);
    await events.pause(); // fake orders: we only count deliveries here
    try {
      const [a, b] = await Promise.all([
        relay.relayPending(),
        relay.relayPending(),
      ]);
      expect(a + b).toBe(30);
      expect(await events.getJobCountByTypes('waiting', 'prioritized')).toBe(
        30,
      );
      expect(await outbox.countDocuments({ status: 'sent' })).toBe(30);
    } finally {
      await events.obliterate({ force: true });
      await events.resume();
    }
  });
});
