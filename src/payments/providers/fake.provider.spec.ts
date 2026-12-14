import { InvalidWebhookSignatureError } from '../payment-provider';
import { FakePaymentProvider } from './fake.provider';

/** Phase 4, Step 1: the provider tests use instead of the network. */
describe('FakePaymentProvider', () => {
  const fake = () =>
    new FakePaymentProvider({
      webhookSecret: 'fake-secret',
      publicUrl: 'http://localhost:3001',
    });
  const input = {
    orderNumber: 'ORD-2026-000001',
    amount: 15000,
    currency: 'EGP',
    customer: { name: 'A', email: 'a@b.c', phone: '+201000000000' },
    idempotencyKey: 'k1',
  };

  it('createPayment is idempotent per key, like a real provider', async () => {
    const p = fake();
    const a = await p.createPayment(input);
    const b = await p.createPayment(input);
    const c = await p.createPayment({ ...input, idempotencyKey: 'k2' });
    expect(a).toEqual(b);
    expect(c.providerRef).not.toBe(a.providerRef);
    expect(a.checkoutUrl).toContain(a.providerRef);
  });

  it('can be told to fail (provider outage)', async () => {
    const p = fake();
    p.failNextCreate();
    await expect(p.createPayment(input)).rejects.toThrow();
    await expect(p.createPayment(input)).resolves.toBeDefined();
  });

  it('signs webhooks over the RAW body; a re-serialized body fails', () => {
    const p = fake();
    const { rawBody, headers } = p.webhook({
      providerRef: 'fake_1',
      status: 'succeeded',
      amount: 15000,
    });
    const event = p.parseWebhook({ rawBody, headers, query: {} });
    expect(event).toMatchObject({ providerRef: 'fake_1', status: 'succeeded' });

    // Same data, different bytes (pretty-printed): must NOT verify.
    const reformatted = Buffer.from(
      JSON.stringify(JSON.parse(rawBody.toString()), null, 2),
    );
    expect(() =>
      p.parseWebhook({ rawBody: reformatted, headers, query: {} }),
    ).toThrow(InvalidWebhookSignatureError);
  });

  it('rejects an unsigned webhook', () => {
    const p = fake();
    const { rawBody } = p.webhook({
      providerRef: 'fake_1',
      status: 'succeeded',
      amount: 1,
    });
    expect(() => p.parseWebhook({ rawBody, headers: {}, query: {} })).toThrow(
      InvalidWebhookSignatureError,
    );
  });
});
