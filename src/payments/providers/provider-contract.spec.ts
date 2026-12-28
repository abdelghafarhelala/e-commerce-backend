import { createHmac } from 'node:crypto';
import {
  InvalidWebhookSignatureError,
  type PaymentEventStatus,
  type PaymentProvider,
  type WebhookRequest,
} from '../payment-provider';
import { FakePaymentProvider } from './fake.provider';
import { PAYMOB_HMAC_FIELDS, PaymobPaymentProvider } from './paymob.provider';
import { XPayPaymentProvider } from './xpay.provider';

/**
 * Phase 10, Step 5: a CONTRACT test. Hundreds of e2e tests use the fake
 * provider; they only prove something if the fake keeps the same promises
 * as Paymob and XPay. So the promises are written ONCE, below, and every
 * adapter must pass them all.
 *
 * Each adapter gets a small "harness": the code that plays the provider,
 * i.e. builds a webhook in that provider's own format and signs it the way
 * its documentation says (no network: a test secret).
 */
interface Harness {
  provider: PaymentProvider;
  /** A correctly signed webhook for one payment. */
  webhook(e: {
    ref: string;
    status: Exclude<PaymentEventStatus, 'refunded'>;
    amount: number;
  }): WebhookRequest;
}

/** Changes the body after signing (an attacker lowering the amount). */
const tampered = (req: WebhookRequest): WebhookRequest => ({
  ...req,
  rawBody: Buffer.from(req.rawBody.toString().replace(/\d{4,}/, '1')),
});
const unsigned = (req: WebhookRequest): WebhookRequest => ({
  ...req,
  query: {},
  headers: { 'content-type': 'application/json' },
});

// ---- The three harnesses.

function fakeHarness(): Harness {
  const provider = new FakePaymentProvider({
    webhookSecret: 'fake-secret',
    publicUrl: 'http://localhost:3001',
  });
  return {
    provider,
    webhook: ({ ref, status, amount }) => {
      const { rawBody, headers } = provider.webhook({
        providerRef: ref,
        status,
        amount,
        eventId: `evt_${ref}_${status}`,
      });
      return { rawBody, headers, query: {} };
    },
  };
}

function paymobHarness(): Harness {
  const secret = 'paymob-test-hmac';
  const provider = new PaymobPaymentProvider({
    secretKey: 'sk',
    publicKey: 'pk',
    apiKey: 'ak',
    hmacSecret: secret,
    cardIntegrationId: 1,
    walletIntegrationId: 2,
    deadlineMinutes: 15,
    baseUrl: 'https://accept.paymob.com',
    publicUrl: 'https://shop.test',
    returnUrl: (n: string) => `https://shop.test/payments/return?order=${n}`,
  });
  return {
    provider,
    webhook: ({ ref, status, amount }) => {
      const obj = {
        id: 192036465,
        pending: status === 'pending',
        amount_cents: amount,
        success: status === 'succeeded',
        is_auth: false,
        is_capture: false,
        is_standalone_payment: true,
        is_voided: false,
        is_refunded: false,
        is_3d_secure: true,
        integration_id: 1,
        has_parent_transaction: false,
        error_occured: status === 'failed',
        currency: 'EGP',
        owner: 302852,
        created_at: '2026-12-14T10:15:00.000000',
        order: { id: Number(ref), merchant_order_id: 'ORD-2026-000001' },
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
      };
      // Paymob signs a fixed list of fields, joined in a documented order.
      const values = PAYMOB_HMAC_FIELDS.map((path) =>
        path
          .split('.')
          .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], obj),
      );
      const hmac = createHmac('sha512', secret)
        .update(values.map(String).join(''))
        .digest('hex');
      return {
        rawBody: Buffer.from(JSON.stringify({ type: 'TRANSACTION', obj })),
        query: { hmac },
        headers: { 'content-type': 'application/json' },
      };
    },
  };
}

function xpayHarness(): Harness {
  const secret = 'whsec_test_123';
  const now = 1_800_000_000; // seconds
  const provider = new XPayPaymentProvider({
    secretKey: 'sk_test_abc',
    webhookSecret: secret,
    baseUrl: 'https://api.xpay.app',
    returnUrl: (n: string) => `https://shop.test/payments/return?order=${n}`,
    deadlineMinutes: 31,
    methods: ['card', 'fawry'],
    now: () => now * 1000,
  });
  const type = {
    succeeded: 'checkout.session.completed',
    pending: 'checkout.session.completed', // completed, but not paid yet
    failed: 'checkout.session.async_payment_failed',
  } as const;
  return {
    provider,
    webhook: ({ ref, status, amount }) => {
      const raw = JSON.stringify({
        id: `evt_${ref}_${status}`,
        object: 'event',
        type: type[status],
        created: '2026-12-14T10:00:00.000Z',
        livemode: false,
        data: {
          object: {
            id: ref,
            object: 'checkout.session',
            status: 'complete',
            paymentStatus: status === 'succeeded' ? 'paid' : 'unpaid',
            currency: 'EGP',
            amountTotal: amount,
            paymentIntentId: `pi_${ref}`,
          },
        },
      });
      const signature = `t=${now},v1=${createHmac('sha256', secret).update(`${now}.${raw}`).digest('hex')}`;
      return {
        rawBody: Buffer.from(raw),
        query: {},
        headers: { 'xpay-signature': signature },
      };
    },
  };
}

// ---- The contract: what every payment provider adapter promises.

describe.each([
  ['fake', fakeHarness],
  ['paymob', paymobHarness],
  ['xpay', xpayHarness],
])('payment provider contract: %s', (_, makeHarness) => {
  const h = makeHarness();
  const ref = '217503754';

  it('a signed "paid" webhook becomes OUR event: succeeded, same reference, amount in piasters, EGP', () => {
    const event = h.provider.parseWebhook(
      h.webhook({ ref, status: 'succeeded', amount: 150050 }),
    );
    expect(event).toMatchObject({
      providerRef: ref,
      status: 'succeeded',
      amount: 150050, // piasters: 1,500.50 EGP, never 1500.5
      currency: 'EGP',
    });
    expect(Number.isInteger(event?.amount)).toBe(true);
    expect(event?.eventId).toEqual(expect.any(String));
    expect(event?.eventId.length).toBeGreaterThan(0);
    expect(event?.occurredAt).toBeInstanceOf(Date);
    expect(Number.isNaN(event?.occurredAt.getTime())).toBe(false);
  });

  it('the same webhook twice gives the same event id (our deduplication key)', () => {
    const req = h.webhook({ ref, status: 'succeeded', amount: 25000 });
    expect(h.provider.parseWebhook(req)?.eventId).toBe(
      h.provider.parseWebhook(req)?.eventId,
    );
  });

  it('"paid" and "failed" for the same payment are different events', () => {
    const paid = h.provider.parseWebhook(
      h.webhook({ ref, status: 'succeeded', amount: 25000 }),
    );
    const failed = h.provider.parseWebhook(
      h.webhook({ ref, status: 'failed', amount: 25000 }),
    );
    expect(failed?.status).toBe('failed');
    expect(failed?.eventId).not.toBe(paid?.eventId);
  });

  it('a payment not finished yet is "pending", never "succeeded"', () => {
    expect(
      h.provider.parseWebhook(
        h.webhook({ ref, status: 'pending', amount: 25000 }),
      )?.status,
    ).toBe('pending');
  });

  it('a body changed after signing is refused', () => {
    const req = h.webhook({ ref, status: 'succeeded', amount: 150050 });
    expect(() => h.provider.parseWebhook(tampered(req))).toThrow(
      InvalidWebhookSignatureError,
    );
  });

  it('a webhook without a signature is refused', () => {
    const req = h.webhook({ ref, status: 'succeeded', amount: 150050 });
    expect(() => h.provider.parseWebhook(unsigned(req))).toThrow(
      InvalidWebhookSignatureError,
    );
  });
});
