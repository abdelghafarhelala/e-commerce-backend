import { createHmac } from 'node:crypto';
import { InvalidWebhookSignatureError } from '../payment-provider';
import { PAYMOB_HMAC_FIELDS, PaymobPaymentProvider } from './paymob.provider';

/**
 * Phase 4, Step 1: Paymob signs a FIXED LIST OF FIELDS of `obj`, joined in a
 * documented order (not the raw body). These tests pin that behaviour; the
 * real proof is one sandbox payment through the tunnel.
 */
describe('PaymobPaymentProvider.parseWebhook', () => {
  const secret = 'test-hmac-secret';
  const provider = new PaymobPaymentProvider({
    secretKey: 'sk',
    publicKey: 'pk',
    hmacSecret: secret,
    cardIntegrationId: 1,
    baseUrl: 'https://accept.paymob.com',
    publicUrl: 'https://shop.test',
    returnUrl: (n: string) => `https://shop.test/payments/return?order=${n}`,
  });

  const transaction = (overrides: Record<string, unknown> = {}) => ({
    id: 192036465,
    pending: false,
    amount_cents: 150000,
    success: true,
    is_auth: false,
    is_capture: false,
    is_standalone_payment: true,
    is_voided: false,
    is_refunded: false,
    is_3d_secure: true,
    integration_id: 1,
    has_parent_transaction: false,
    error_occured: false,
    currency: 'EGP',
    owner: 302852,
    created_at: '2026-12-14T10:15:00.000000',
    order: { id: 217503754, merchant_order_id: 'ORD-2026-000001' },
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
    ...overrides,
  });

  /** What Paymob does: pick the fields, in order, and join them. */
  const sign = (obj: ReturnType<typeof transaction>) => {
    const values = PAYMOB_HMAC_FIELDS.map((path) =>
      path
        .split('.')
        .reduce<unknown>(
          (o, k) => (o as Record<string, unknown> | undefined)?.[k],
          obj,
        ),
    );
    return createHmac('sha512', secret)
      .update(values.map((v) => String(v)).join(''))
      .digest('hex');
  };

  const call = (obj: ReturnType<typeof transaction>, hmac: string) =>
    provider.parseWebhook({
      rawBody: Buffer.from(JSON.stringify({ type: 'TRANSACTION', obj })),
      query: { hmac },
      headers: {},
    });

  it('accepts a correctly signed transaction and maps it to OUR event shape', () => {
    const obj = transaction();
    expect(call(obj, sign(obj))).toEqual({
      eventId: 'paymob:txn:192036465:succeeded',
      providerRef: '217503754',
      providerTransactionId: '192036465',
      status: 'succeeded',
      amount: 150000,
      currency: 'EGP',
      occurredAt: new Date('2026-12-14T10:15:00.000Z'),
    });
  });

  it('rejects a payload changed after signing (e.g. amount lowered)', () => {
    const obj = transaction();
    const hmac = sign(obj);
    expect(() => call({ ...obj, amount_cents: 100 }, hmac)).toThrow(
      InvalidWebhookSignatureError,
    );
  });

  it('rejects a missing or malformed hmac', () => {
    const obj = transaction();
    expect(() => call(obj, '')).toThrow(InvalidWebhookSignatureError);
    expect(() => call(obj, 'abc')).toThrow(InvalidWebhookSignatureError);
  });

  it('maps pending, failed and refunded transactions', () => {
    const pending = transaction({ success: false, pending: true });
    expect(call(pending, sign(pending)).status).toBe('pending');
    const failed = transaction({ success: false });
    expect(call(failed, sign(failed)).status).toBe('failed');
    const refunded = transaction({ is_refunded: true });
    expect(call(refunded, sign(refunded)).status).toBe('refunded');
  });
});
