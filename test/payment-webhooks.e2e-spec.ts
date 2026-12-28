import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../src/payments/payment-provider';
import { FakePaymentProvider } from '../src/payments/providers/fake.provider';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Phase 4, Step 4: the webhook endpoint. Public (no JWT), so EVERY request
 * is signature-checked over the raw body bytes.
 */
describe('Payment webhook endpoint (e2e)', () => {
  let t: TestContext;
  let provider: FakePaymentProvider;

  beforeAll(async () => {
    t = await createTestApp();
    provider = t.app.get(PAYMENT_PROVIDER);
  });
  beforeEach(() => t.resetDb());
  afterAll(() => t.close());

  const events = () => t.getModel<any>('WebhookEvent');
  const send = (rawBody: Buffer, headers: Record<string, string>) =>
    t
      .http()
      .post('/payments/webhooks/fake')
      .set(headers)
      .send(rawBody.toString());

  it('a correctly signed webhook is accepted (200) and stored, raw', async () => {
    const { rawBody, headers } = provider.webhook({
      providerRef: 'fake_unknown',
      status: 'succeeded',
      amount: 15000,
      eventId: 'evt_1',
    });
    await send(rawBody, headers).expect(200);
    const stored = await events().findOne({ eventId: 'evt_1' }).lean();
    expect(stored).toMatchObject({ provider: 'fake', signatureValid: true });
    expect(stored.payload).toMatchObject({ providerRef: 'fake_unknown' });
  });

  it('a bad signature is 401, stored as rejected, never processed', async () => {
    const { rawBody } = provider.webhook({
      providerRef: 'fake_1',
      status: 'succeeded',
      amount: 15000,
    });
    await send(rawBody, {
      'content-type': 'application/json',
      'x-fake-signature': 'ab'.repeat(32),
    }).expect(401);
    await send(rawBody, { 'content-type': 'application/json' }).expect(401);
    const stored = await events().find().lean();
    expect(stored).toHaveLength(2);
    expect(stored.every((e: any) => !e.signatureValid)).toBe(true);
    expect(stored.every((e: any) => e.result === 'rejected')).toBe(true);
  });

  it('verifies the RAW bytes: same JSON with different spacing fails', async () => {
    const { rawBody, headers } = provider.webhook({
      providerRef: 'fake_1',
      status: 'succeeded',
      amount: 15000,
    });
    const respaced = Buffer.from(
      JSON.stringify(JSON.parse(rawBody.toString()), null, 2),
    );
    await send(respaced, headers).expect(401);
  });

  it('a provider we are not configured for is 404', async () => {
    const { rawBody, headers } = provider.webhook({
      providerRef: 'fake_1',
      status: 'succeeded',
      amount: 1,
    });
    await t
      .http()
      .post('/payments/webhooks/paymob')
      .set(headers)
      .send(rawBody.toString())
      .expect(404);
  });

  it('needs no login (the provider has no JWT)', async () => {
    const { rawBody, headers } = provider.webhook({
      providerRef: 'fake_1',
      status: 'pending',
      amount: 1,
    });
    const res = await send(rawBody, headers);
    expect(res.status).not.toBe(401);
  });

  it('the return page never trusts its query string', async () => {
    const res = await t
      .http()
      .get('/payments/return?success=true&order=ORD-2026-000001')
      .expect(200);
    expect(res.body.data).toEqual({ status: 'checking' });
  });

  /** Unsigned news (Paymob): never believed, it only makes us ask. */
  describe('a hint', () => {
    let pay: ReturnType<typeof paymentHelpers>;
    let asked: jest.SpyInstance;

    beforeEach(async () => {
      const shop = shopHelpers(t);
      await shop.init();
      pay = paymentHelpers(t, shop);
      asked = jest.spyOn(provider, 'fetchStatus');
      (provider as PaymentProvider).hintIn = ({ rawBody }) =>
        (JSON.parse(rawBody.toString()) as { hint?: string }).hint ?? null;
    });
    afterEach(() => {
      delete (provider as PaymentProvider).hintIn;
      jest.restoreAllMocks();
    });
    const hint = (ref: string) =>
      send(Buffer.from(JSON.stringify({ hint: ref, status: 'succeeded' })), {
        'content-type': 'application/json',
      }).expect(200);

    it('she paid: the order is paid at once', async () => {
      const { order, providerRef } = await pay.cardOrder();
      provider.setStatus(providerRef, 'succeeded', order.total);
      await hint(providerRef);
      const { paymentStatus } = await pay.order(order.orderNumber);
      expect(paymentStatus).toBe('paid');
    });

    it('somebody lies: the provider says no, so nothing changes', async () => {
      const { order, providerRef } = await pay.cardOrder();
      await hint(providerRef);
      expect(asked).toHaveBeenCalledTimes(1);
      const saved = await pay.order(order.orderNumber);
      expect(saved.status).toBe('awaiting_payment');
    });

    it('her second card works, after the first was refused', async () => {
      const { order, providerRef } = await pay.cardOrder();
      const { total: amount } = order;
      await pay.deliver({ providerRef, status: 'failed', amount }).expect(200);
      provider.setStatus(providerRef, 'succeeded', amount);
      await hint(providerRef);
      const { paymentStatus } = await pay.order(order.orderNumber);
      expect(paymentStatus).toBe('paid');
    });

    it('many of them do not make us ask many times', async () => {
      const { providerRef } = await pay.cardOrder();
      await Promise.all(Array.from({ length: 5 }, () => hint(providerRef)));
      expect(asked).toHaveBeenCalledTimes(1);
    });

    it('an unknown payment, or one that is paid: we do not ask', async () => {
      const { order, providerRef } = await pay.cardOrder();
      await pay
        .deliver({ providerRef, status: 'succeeded', amount: order.total })
        .expect(200);
      await hint(providerRef);
      await hint('fake_unknown');
      expect(asked).not.toHaveBeenCalled();
    });
  });
});
