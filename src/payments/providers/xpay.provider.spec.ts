import { createHmac } from 'node:crypto';
import { InvalidWebhookSignatureError } from '../payment-provider';
import { XPayPaymentProvider } from './xpay.provider';

/**
 * XPay (Egypt) adapter, from docs.xpay.app. Webhooks are signed like
 * Stripe: header `XPay-Signature: t=<unix>,v1=<hex>`, HMAC-SHA256 of
 * `${t}.${rawBody}`, rejected when older than 5 minutes.
 */
describe('XPayPaymentProvider', () => {
  const secret = 'whsec_test_123';
  const now = 1_800_000_000; // seconds
  const provider = new XPayPaymentProvider({
    secretKey: 'sk_test_abc',
    webhookSecret: secret,
    baseUrl: 'https://api.xpay.app',
    returnUrl: (n) => `https://shop.test/payments/return?order=${n}`,
    cancelUrl: (n) => `https://shop.test/payments/return?order=${n}&back=1`,
    deadlineMinutes: 31,
    methods: ['card', 'fawry'],
    now: () => now * 1000,
  });

  const sign = (raw: string, t = now) =>
    `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;

  const event = (type: string, object: Record<string, unknown>) =>
    JSON.stringify({
      id: 'evt_test_1',
      object: 'event',
      type,
      created: '2026-12-14T10:00:00.000Z',
      livemode: false,
      data: { object },
    });

  const session = (over: Record<string, unknown> = {}) => ({
    id: 'cs_test_1',
    object: 'checkout.session',
    status: 'complete',
    paymentStatus: 'paid',
    currency: 'EGP',
    amountTotal: 25000,
    paymentIntentId: 'pi_test_1',
    ...over,
  });

  const parse = (raw: string, signature: string | undefined) =>
    provider.parseWebhook({
      rawBody: Buffer.from(raw),
      query: {},
      headers: signature ? { 'xpay-signature': signature } : {},
    });

  describe('webhook signature', () => {
    const raw = event('checkout.session.completed', session());

    it('accepts a correctly signed event', () => {
      expect(parse(raw, sign(raw))).toMatchObject({ status: 'succeeded' });
    });

    it('rejects a changed body, a wrong secret, or no header', () => {
      expect(() => parse(raw.replace('25000', '100'), sign(raw))).toThrow(
        InvalidWebhookSignatureError,
      );
      const wrong = `t=${now},v1=${createHmac('sha256', 'whsec_other').update(`${now}.${raw}`).digest('hex')}`;
      expect(() => parse(raw, wrong)).toThrow(InvalidWebhookSignatureError);
      expect(() => parse(raw, undefined)).toThrow(InvalidWebhookSignatureError);
      expect(() => parse(raw, 'garbage')).toThrow(InvalidWebhookSignatureError);
    });

    it('rejects a correctly signed but OLD event (replay attack)', () => {
      expect(() => parse(raw, sign(raw, now - 301))).toThrow(
        /too old|timestamp/,
      );
      expect(parse(raw, sign(raw, now - 299))).not.toBeNull();
    });
  });

  describe('mapping events to OUR shape', () => {
    const map = (type: string, object: Record<string, unknown>) => {
      const raw = event(type, object);
      return parse(raw, sign(raw));
    };

    it('completed + paid -> succeeded, with the session id as our reference', () => {
      expect(map('checkout.session.completed', session())).toEqual({
        eventId: 'evt_test_1',
        providerRef: 'cs_test_1',
        providerTransactionId: 'pi_test_1',
        status: 'succeeded',
        amount: 25000,
        currency: 'EGP',
        occurredAt: new Date('2026-12-14T10:00:00.000Z'),
      });
    });

    it('completed but UNPAID (e.g. Fawry reference issued) -> pending, never paid', () => {
      expect(
        map('checkout.session.completed', session({ paymentStatus: 'unpaid' }))
          ?.status,
      ).toBe('pending');
    });

    it('a Fawry number -> pending, with the number and until when it works', () => {
      const voucher = (details: Record<string, unknown> | null) =>
        map(
          'checkout.session.completed',
          session({
            paymentStatus: 'unpaid',
            paymentIntent: {
              id: 'pi_test_1',
              nextAction: details && { displayVoucherDetails: details },
            },
          }),
        )?.voucher;
      expect(
        voucher({
          reference: '987654321',
          expiresAt: '2026-12-15T10:00:00.000Z',
          instructions: 'x',
        }),
      ).toEqual({
        reference: '987654321',
        expiresAt: new Date('2026-12-15T10:00:00.000Z'),
      });
      // Without a day we can read, our own limit counts.
      expect(voucher({ reference: 987654321, expiresAt: 'soon' })).toEqual({
        reference: '987654321',
        expiresAt: null,
      });
      expect(voucher({ reference: '' })).toBeUndefined();
      expect(voucher(null)).toBeUndefined();
    });

    it('async success, async failure and expiry', () => {
      expect(
        map('checkout.session.async_payment_succeeded', session())?.status,
      ).toBe('succeeded');
      expect(
        map(
          'checkout.session.async_payment_failed',
          session({ paymentStatus: 'unpaid' }),
        )?.status,
      ).toBe('failed');
      expect(
        map(
          'checkout.session.expired',
          session({ status: 'expired', paymentStatus: 'unpaid' }),
        )?.status,
      ).toBe('failed');
    });

    it('a succeeded refund -> refunded, found by payment intent (no session id on refunds)', () => {
      expect(
        map('refund.updated', {
          id: 're_1',
          object: 'refund',
          status: 'succeeded',
          amount: 25000,
          currency: 'EGP',
          paymentIntentId: 'pi_test_1',
        }),
      ).toMatchObject({
        status: 'refunded',
        providerRef: null,
        providerTransactionId: 'pi_test_1',
        amount: 25000,
      });
    });

    it('events we do not use are verified, then ignored (null)', () => {
      expect(map('customer.created', { id: 'cus_1' })).toBeNull();
      expect(
        map('refund.created', {
          id: 're_1',
          status: 'pending',
          amount: 1,
          currency: 'EGP',
          paymentIntentId: 'pi_1',
        }),
      ).toBeNull();
    });
  });

  describe('API calls', () => {
    let calls: { url: string; init: RequestInit }[];
    beforeEach(() => {
      calls = [];
      jest.spyOn(global, 'fetch').mockImplementation((url, init) => {
        calls.push({ url: url as string, init: init ?? {} });
        return Promise.resolve(
          new Response(
            JSON.stringify(
              session({
                status: 'open',
                paymentStatus: 'unpaid',
                url: 'https://checkout.xpay.app/c/cs_test_1',
              }),
            ),
            { status: 201 },
          ),
        );
      });
    });
    afterEach(() => jest.restoreAllMocks());

    it('createPayment: hosted session in piasters, bearer key, idempotency key, order in metadata', async () => {
      const created = await provider.createPayment({
        orderNumber: 'ORD-2026-000001',
        amount: 25000,
        currency: 'EGP',
        customer: {
          name: 'Sara Ali',
          email: 's@x.com',
          phone: '+201001234567',
        },
        idempotencyKey: 'ORD-2026-000001:k1',
      });
      expect(created).toEqual({
        providerRef: 'cs_test_1',
        checkoutUrl: 'https://checkout.xpay.app/c/cs_test_1',
      });

      const [call] = calls;
      expect(call.url).toBe('https://api.xpay.app/checkout/sessions');
      const headers = call.init.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer sk_test_abc');
      expect(headers['Idempotency-Key']).toBe('ORD-2026-000001:k1');
      const body = JSON.parse(call.init.body as string) as unknown;
      expect(body).toMatchObject({
        mode: 'payment',
        currency: 'EGP',
        lineItems: [
          {
            quantity: 1,
            priceData: {
              currency: 'EGP',
              unitAmount: 25000,
              productData: { name: 'Order ORD-2026-000001' },
            },
          },
        ],
        afterCompletion: {
          type: 'redirect',
          redirect: {
            url: 'https://shop.test/payments/return?order=ORD-2026-000001',
          },
        },
        cancelUrl:
          'https://shop.test/payments/return?order=ORD-2026-000001&back=1',
        metadata: { orderNumber: 'ORD-2026-000001' },
        expiresAfterMinutes: 30,
        paymentMethodTypes: ['card', 'fawry'],
      });
    });

    it("the page expires 1 minute before our deadline (never below XPay's 30)", async () => {
      const at = (deadlineMinutes: number) =>
        new XPayPaymentProvider({
          secretKey: 'sk_test_abc',
          webhookSecret: secret,
          baseUrl: 'https://api.xpay.app',
          returnUrl: (n) => `https://shop.test/payments/return?order=${n}`,
          deadlineMinutes,
          methods: ['card'],
        }).createPayment({
          orderNumber: 'ORD-1',
          amount: 100,
          currency: 'EGP',
          customer: { name: 'A', email: 'a@b.c', phone: '+201000000000' },
          idempotencyKey: 'k',
        });
      await at(31);
      await at(45);
      const sent = calls.map(
        (c) =>
          (JSON.parse(c.init.body as string) as { expiresAfterMinutes: number })
            .expiresAfterMinutes,
      );
      expect(sent).toEqual([30, 44]);
    });

    it('refund: by payment intent, full amount, idempotency key', async () => {
      await provider.refund({
        providerTransactionId: 'pi_test_1',
        amount: 25000,
        alreadyRefunded: 0,
        idempotencyKey: 'refund:ORD-2026-000001',
      });
      const [call] = calls;
      expect(call.url).toBe('https://api.xpay.app/refunds');
      expect(
        (call.init.headers as Record<string, string>)['Idempotency-Key'],
      ).toBe('refund:ORD-2026-000001');
      expect(JSON.parse(call.init.body as string)).toMatchObject({
        paymentIntentId: 'pi_test_1',
        amount: 25000,
      });
    });

    it('fetchStatus reads the session (reconciliation)', async () => {
      const result = await provider.fetchStatus('cs_test_1');
      expect(calls[0].url).toBe(
        'https://api.xpay.app/checkout/sessions/cs_test_1',
      );
      expect(calls[0].init.method).toBe('GET');
      expect(result?.status).toBe('pending'); // open + unpaid
    });
  });
});
