import { PAYMENT_PROVIDER } from '../src/payments/payment-provider';
import { FakePaymentProvider } from '../src/payments/providers/fake.provider';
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
});
