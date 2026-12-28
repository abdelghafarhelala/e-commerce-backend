import { createHmac } from 'node:crypto';
import {
  InvalidWebhookSignatureError,
  PaymentProviderError,
} from '../payment-provider';
import { PAYMOB_HMAC_FIELDS, PaymobPaymentProvider } from './paymob.provider';

/**
 * Paymob signs a FIXED LIST OF FIELDS of `obj`, joined in a documented order
 * (not the raw body). What is not on that list can be changed by anybody who
 * has seen one signed message, and her browser gets one after she paid.
 */
const secret = 'test-hmac-secret';
const now = Date.parse('2026-12-14T08:15:30.000Z');
const PAID = 150000;

const make = (walletIntegrationId: number | null = 2) =>
  new PaymobPaymentProvider({
    secretKey: 'egy_sk_test_1',
    publicKey: 'egy_pk_test_1',
    apiKey: 'api-key',
    hmacSecret: secret,
    cardIntegrationId: 1,
    walletIntegrationId,
    baseUrl: 'https://accept.paymob.com',
    publicUrl: 'https://api.shop.test',
    returnUrl: (n: string) => `https://shop.test/order?order=${n}`,
    deadlineMinutes: 15,
    now: () => now,
  });

const transaction = (overrides: Record<string, unknown> = {}) => ({
  id: 192036465,
  pending: false,
  amount_cents: PAID,
  success: true,
  is_auth: false,
  is_capture: false,
  is_standalone_payment: true,
  is_voided: false,
  is_refunded: false,
  is_void: false,
  is_refund: false,
  refunded_amount_cents: 0,
  parent_transaction: null as number | null,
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
type Transaction = ReturnType<typeof transaction>;

/** The money going back: a transaction of its own, a child of the payment. */
const refundOf = (amount: number, over: Record<string, unknown> = {}) =>
  transaction({
    id: 192099999,
    amount_cents: amount,
    is_refund: true,
    has_parent_transaction: true,
    parent_transaction: 192036465,
    ...over,
  });

/** What Paymob does: pick the fields, in order, and join them. */
const sign = (obj: Transaction) => {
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

const call = (obj: Transaction, hmac = sign(obj), type = 'TRANSACTION') =>
  make().parseWebhook({
    rawBody: Buffer.from(JSON.stringify({ type, obj })),
    query: { hmac },
    headers: {},
  });

describe('PaymobPaymentProvider.parseWebhook', () => {
  it('accepts a correctly signed transaction and maps it to OUR event shape', () => {
    expect(call(transaction())).toEqual({
      eventId: 'paymob:txn:192036465:succeeded',
      providerRef: '217503754',
      providerTransactionId: '192036465',
      status: 'succeeded',
      amount: PAID,
      currency: 'EGP',
      // Paymob's time has no zone (Cairo? UTC?): the time we heard it.
      occurredAt: new Date(now),
      method: 'card',
    });
  });

  it('a time WITH a zone is used', () => {
    const obj = transaction({ created_at: '2026-12-14T10:15:00.123456+02:00' });
    expect(call(obj)?.occurredAt).toEqual(new Date('2026-12-14T08:15:00.123Z'));
  });

  it('a mobile wallet', () => {
    const obj = transaction({
      source_data: { pan: '01010101010', sub_type: 'wallet', type: 'wallet' },
    });
    expect(call(obj)).toMatchObject({ status: 'succeeded', method: 'wallet' });
  });

  it('rejects a payload changed after signing (e.g. amount lowered)', () => {
    const obj = transaction();
    expect(() => call({ ...obj, amount_cents: 100 }, sign(obj))).toThrow(
      InvalidWebhookSignatureError,
    );
  });

  it('rejects a missing or malformed hmac', () => {
    const obj = transaction();
    expect(() => call(obj, '')).toThrow(InvalidWebhookSignatureError);
    expect(() => call(obj, 'abc')).toThrow(InvalidWebhookSignatureError);
  });

  it('maps pending and failed transactions', () => {
    const pending = transaction({ success: false, pending: true });
    expect(call(pending)?.status).toBe('pending');
    expect(call(transaction({ success: false }))?.status).toBe('failed');
  });

  it('money that went back is "refunded", never a second payment', () => {
    expect(call(refundOf(50000))).toEqual({
      eventId: 'paymob:refund:192099999',
      providerRef: '217503754',
      providerTransactionId: '192036465', // the payment, not the refund
      status: 'refunded',
      amount: 50000,
      currency: 'EGP',
      occurredAt: new Date(now),
      refundId: '192099999',
    });
    // Cancelled in Paymob's dashboard on the same day.
    const voided = refundOf(PAID, { is_refund: false, is_void: true });
    expect(call(voided)).toMatchObject({ status: 'refunded', amount: PAID });
  });

  it('a refund that failed or is not final is no news about the payment', () => {
    expect(call(refundOf(50000, { success: false }))).toBeNull();
    expect(call(refundOf(50000, { success: false, pending: true }))).toBeNull();
  });

  it('the payment itself, told again after a refund: only when ALL went back', () => {
    const again = (refunded: number) =>
      call(transaction({ is_refunded: true, refunded_amount_cents: refunded }));
    expect(again(PAID)).toMatchObject({ status: 'refunded', amount: PAID });
    expect(again(50000)).toBeNull();
  });

  it('she can not turn the signed message in her browser into a refund', () => {
    const obj = transaction();
    // `is_refund` and `parent_transaction` are not signed.
    const forged = { ...obj, is_refund: true, parent_transaction: 5 };
    expect(call(forged, sign(obj))).toMatchObject({
      status: 'succeeded',
      providerTransactionId: '192036465',
    });
  });

  it('other signed news (e.g. a saved card) is not for us', () => {
    const obj = transaction();
    expect(call(obj, sign(obj), 'TOKEN')).toBeNull();
  });
});

/**
 * What really comes to the `notification_url` of a payment page (seen on
 * staging, 28 Dec 2026). Not in Paymob's documentation, and its `hmac` isn't
 * made like the documented one: so it only makes us ask.
 */
describe('PaymobPaymentProvider.hintIn', () => {
  const read = (body: unknown) =>
    make().hintIn({
      rawBody: Buffer.from(
        typeof body === 'string' ? body : JSON.stringify(body),
      ),
      query: {},
      headers: {},
    });

  it('says which payment to ask about, and nothing else', () => {
    const news = {
      paymob_request_id: null,
      intention: { id: 'pi_test_1' },
      hmac: 'd32f',
      transaction: { id: 604003709, success: true, order: { id: 217503754 } },
      partner_digest: null,
    };
    expect(read(news)).toBe('217503754');
  });

  it('the documented message is not a hint: its signature is checked', () => {
    const obj = transaction();
    expect(read({ type: 'TRANSACTION', obj })).toBeNull();
    expect(read({ type: 'TRANSACTION', obj, transaction: obj })).toBeNull();
  });

  it('anything else is not a hint', () => {
    const strange: unknown[] = ['{', 'null', '[]', {}, { transaction: null }];
    strange.push({ transaction: {} }, { transaction: { order: null } });
    strange.push({ transaction: { order: { id: { $ne: null } } } });
    for (const body of strange) expect(read(body)).toBeNull();
  });
});

describe('PaymobPaymentProvider, asking Paymob', () => {
  interface Call {
    method: string;
    path: string;
    auth: string | undefined;
    body: Record<string, unknown> | undefined;
  }
  let calls: Call[];
  let answers: Record<string, () => { status?: number; body: unknown }>;

  beforeEach(() => {
    calls = [];
    answers = { '/api/auth/tokens': () => ({ body: { token: 'tok' } }) };
    jest.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      const { pathname: path } = new URL(url as string);
      calls.push({
        method: init?.method ?? 'GET',
        path,
        auth: (init?.headers as Record<string, string>).Authorization,
        body: init?.body
          ? (JSON.parse(init.body as string) as Record<string, unknown>)
          : undefined,
      });
      const { status = 200, body } = answers[path]?.() ?? {
        status: 404,
        body: {},
      };
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const input = {
    orderNumber: 'ORD-2026-000001',
    amount: PAID,
    currency: 'EGP',
    customer: {
      name: 'منى أحمد',
      email: 'mona@example.com',
      phone: '01000000000',
    },
    idempotencyKey: 'ORD-2026-000001:k1',
  };

  describe('the payment page', () => {
    beforeEach(() => {
      answers['/v1/intention/'] = () => ({
        status: 201,
        body: { client_secret: 'cs 1', intention_order_id: 217503754 },
      });
    });

    it('offers card and wallet, and closes 1 minute before our deadline', async () => {
      expect(await make().createPayment(input)).toEqual({
        providerRef: '217503754',
        checkoutUrl:
          'https://accept.paymob.com/unifiedcheckout/?publicKey=egy_pk_test_1&clientSecret=cs%201',
      });
      expect(calls[0].auth).toBe('Token egy_sk_test_1');
      expect(calls[0].body).toMatchObject({
        amount: PAID,
        currency: 'EGP',
        payment_methods: [1, 2],
        expiration: 14 * 60,
        notification_url: 'https://api.shop.test/payments/webhooks/paymob',
        redirection_url: 'https://shop.test/order?order=ORD-2026-000001',
        billing_data: { first_name: 'منى', last_name: 'أحمد' },
      });
    });

    it('cards only, when there is no wallet integration', async () => {
      await make(null).createPayment(input);
      expect(calls[0].body?.payment_methods).toEqual([1]);
    });

    it('asked again after a lost answer: a new reference, or Paymob may refuse it', async () => {
      await make().createPayment(input);
      await make().createPayment(input);
      const [one, two] = calls.map((c) => c.body?.special_reference as string);
      expect(one).toMatch(/^ORD-2026-000001:k1:/);
      expect(two).not.toBe(one);
    });
  });

  describe('did she pay?', () => {
    const inquiry = '/api/ecommerce/orders/transaction_inquiry';

    it('asks with a token of the API key, and keeps the token for a while', async () => {
      answers[inquiry] = () => ({ body: transaction() });
      const provider = make();
      expect(await provider.fetchStatus('217503754')).toMatchObject({
        status: 'succeeded',
        providerRef: '217503754',
        amount: PAID,
      });
      await provider.fetchStatus('217503754');
      expect(calls.map((c) => c.path)).toEqual([
        '/api/auth/tokens',
        inquiry,
        inquiry,
      ]);
      expect(calls[0].body).toEqual({ api_key: 'api-key' });
      expect(calls[1]).toMatchObject({
        method: 'POST',
        auth: 'Bearer tok',
        body: { order_id: '217503754' },
      });
    });

    it('a token that works no more: a new one, once', async () => {
      let isOld = true;
      answers[inquiry] = () => {
        const status = isOld ? 401 : 200;
        isOld = false;
        return { status, body: transaction() };
      };
      expect((await make().fetchStatus('1'))?.status).toBe('succeeded');
      expect(calls.filter((c) => c.path === '/api/auth/tokens')).toHaveLength(
        2,
      );
    });

    it('404: she did not try to pay yet', async () => {
      expect(await make().fetchStatus('1')).toBeNull();
    });
  });

  describe('money back', () => {
    const path = '/api/acceptance/void_refund/refund';
    const payment = (refunded: number) => () => ({
      body: transaction({
        is_refunded: refunded > 0,
        refunded_amount_cents: refunded,
      }),
    });
    const ask = (amount: number, alreadyRefunded = 0) =>
      make().refund({
        providerTransactionId: '192036465',
        amount,
        alreadyRefunded,
        idempotencyKey: 'k',
      });
    const sent = () => calls.filter((c) => c.path === path);

    beforeEach(() => {
      answers['/api/acceptance/transactions/192036465'] = payment(0);
      answers[path] = () => ({ body: refundOf(50000) });
    });

    it("sends it, and Paymob's answer already says that it is done", async () => {
      expect(await ask(50000)).toMatchObject({
        refundId: '192099999',
        event: {
          eventId: 'paymob:refund:192099999',
          status: 'refunded',
          amount: 50000,
        },
      });
      expect(sent()[0]).toMatchObject({
        auth: 'Token egy_sk_test_1',
        body: { transaction_id: 192036465, amount_cents: 50000 },
      });
    });

    it('its answer got lost, and we ask again: NOT sent twice', async () => {
      answers['/api/acceptance/transactions/192036465'] = payment(50000);
      const again = await ask(50000);
      expect(sent()).toHaveLength(0);
      expect(again.event).toMatchObject({
        status: 'refunded',
        amount: 50000,
        providerTransactionId: '192036465',
      });
    });

    it('a second part, after a first one we know about', async () => {
      answers['/api/acceptance/transactions/192036465'] = payment(30000);
      await ask(50000, 30000);
      expect(sent()).toHaveLength(1);
    });

    it('Paymob sent back a sum we do not know: we do not guess', async () => {
      answers['/api/acceptance/transactions/192036465'] = payment(30000);
      await expect(ask(50000)).rejects.toThrow(PaymentProviderError);
      expect(sent()).toHaveLength(0);
    });

    it('refused (e.g. not enough balance): an error, so an admin sees it', async () => {
      answers[path] = () => ({ body: refundOf(50000, { success: false }) });
      await expect(ask(50000)).rejects.toThrow(PaymentProviderError);
    });

    it('accepted but not final: no event, the webhook tells us later', async () => {
      answers[path] = () => ({
        body: refundOf(50000, { success: false, pending: true }),
      });
      expect(await ask(50000)).toEqual({ refundId: '192099999' });
    });
  });
});
