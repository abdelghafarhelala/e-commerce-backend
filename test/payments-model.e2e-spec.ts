import { Types } from 'mongoose';
import { createTestApp, TestContext } from './utils/test-app';

/** Phase 4, Step 2: the database refuses duplicates, not our JS code. */
describe('Payments data model (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
    await t.getModel('Payment').syncIndexes();
    await t.getModel('WebhookEvent').syncIndexes();
  });
  beforeEach(() => t.resetDb());
  afterAll(() => t.close());

  const payment = (over: Record<string, unknown> = {}) => ({
    order: new Types.ObjectId(),
    orderNumber: 'ORD-2026-000001',
    provider: 'fake',
    providerRef: 'fake_1',
    amount: 15000,
    currency: 'EGP',
    checkoutUrl: 'http://x/pay',
    idempotencyKey: 'k1',
    ...over,
  });

  it('a payment starts as "created" and its amount must be integer piasters', async () => {
    const created = await t.getModel<any>('Payment').create(payment());
    expect(created.status).toBe('created');
    await expect(
      t.getModel('Payment').create(payment({ providerRef: 'x', amount: 1.5 })),
    ).rejects.toThrow();
  });

  it('one payment per provider reference', async () => {
    await t.getModel('Payment').create(payment());
    await expect(
      t.getModel('Payment').create(payment({ idempotencyKey: 'k2' })),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('one attempt per order and idempotency key', async () => {
    const order = new Types.ObjectId();
    await t.getModel('Payment').create(payment({ order }));
    await expect(
      t.getModel('Payment').create(payment({ order, providerRef: 'fake_2' })),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('one webhook event per provider and event id', async () => {
    const events = t.getModel('WebhookEvent');
    const e = { provider: 'fake', eventId: 'evt_1', payload: { a: 1 } };
    await events.create(e);
    await expect(events.create(e)).rejects.toMatchObject({ code: 11000 });
    await events.create({ ...e, provider: 'paymob' }); // other provider: fine
  });

  it('orders accept card payment, awaiting_payment and the payment fields', async () => {
    const orders = t.getModel<any>('Order');
    const order = new orders({
      orderNumber: 'ORD-2026-000009',
      user: new Types.ObjectId(),
      items: [],
      shippingAddress: {
        fullName: 'A',
        phone: '+201000000000',
        governorate: 'cairo',
        city: 'c',
        street: 's',
      },
      subtotal: 0,
      shippingFee: 0,
      total: 0,
      paymentMethod: 'card',
      status: 'awaiting_payment',
      paymentDeadline: new Date(),
      idempotencyKey: 'k',
      requestHash: 'h',
    });
    await expect(order.validate()).resolves.toBeUndefined();
    expect(order.paymentStatus).toBe('unpaid');
  });
});
