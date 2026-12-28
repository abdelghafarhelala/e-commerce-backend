import { randomUUID } from 'node:crypto';
import {
  CreatedPayment,
  CreatePaymentInput,
  InvalidWebhookSignatureError,
  PaymentEvent,
  PaymentEventStatus,
  PaymentProvider,
  PaymentProviderError,
  RefundAnswer,
  RefundInput,
  WebhookRequest,
} from '../payment-provider';
import { hmacHex, safeEqualHex } from './signature';

/**
 * Paymob (Egypt) adapter: cards and mobile wallets, from
 * https://developers.paymob.com (Dec 2026).
 *
 * - Payment page: POST /v1/intention/ -> Unified Checkout. One "integration
 *   id" per way to pay, test and live ones apart. Our providerRef is Paymob's
 *   order id: every message about the payment carries it.
 * - After a refused card she can try again on the same page: one order,
 *   several transactions. So "failed" is not the end.
 * - Money going back is a NEW transaction, a child of the payment.
 * - No idempotency keys: before a refund we look at what went back already.
 * - Two ways to log in: the secret key (intention, refund), and a token made
 *   from the API key (questions about transactions).
 */

const TOKEN_MS = 30 * 60_000;

/**
 * The transaction-callback HMAC: SHA-512 over these fields of `obj`,
 * values concatenated in THIS order (Paymob does not sign the raw body).
 *
 * Her browser gets the same signature in the address she comes back to. So
 * a field that is NOT here can be forged by her: never trust one alone.
 */
export const PAYMOB_HMAC_FIELDS = [
  'amount_cents',
  'created_at',
  'currency',
  'error_occured',
  'has_parent_transaction',
  'id',
  'integration_id',
  'is_3d_secure',
  'is_auth',
  'is_capture',
  'is_refunded',
  'is_standalone_payment',
  'is_voided',
  'order.id',
  'owner',
  'pending',
  'source_data.pan',
  'source_data.sub_type',
  'source_data.type',
  'success',
] as const;

interface PaymobTransaction {
  id: number;
  pending: boolean;
  success: boolean;
  is_refunded: boolean;
  is_voided: boolean;
  has_parent_transaction: boolean;
  amount_cents: number;
  currency: string;
  created_at: string;
  order: { id: number } | number;
  source_data?: { type?: string };
  // Not signed:
  is_refund?: boolean;
  is_void?: boolean;
  parent_transaction?: number | null;
  refunded_amount_cents?: number | string;
}

export interface PaymobOptions {
  /** egy_sk_test_... */
  secretKey: string;
  /** egy_pk_test_... It is in the address of the payment page: no secret. */
  publicKey: string;
  apiKey: string;
  hmacSecret: string;
  cardIntegrationId: number;
  /** null: cards only. */
  walletIntegrationId: number | null;
  baseUrl: string;
  /** Public URL of this API (the tunnel in dev). */
  publicUrl: string;
  /** The page she comes back to, whether she paid or not. */
  returnUrl: (orderNumber: string) => string;
  /** The payment page closes 1 minute before our own deadline. */
  deadlineMinutes: number;
  /** Clock, replaceable in tests. */
  now?: () => number;
}

export class PaymobPaymentProvider implements PaymentProvider {
  readonly name = 'paymob' as const;

  private token: { value: string; until: number } | null = null;

  constructor(private readonly opts: PaymobOptions) {}

  async createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    const [firstName, ...rest] = input.customer.name.trim().split(/\s+/);
    const { cardIntegrationId, walletIntegrationId } = this.opts;
    const body = {
      amount: input.amount, // piasters, like ours
      currency: input.currency,
      payment_methods: [
        cardIntegrationId,
        ...(walletIntegrationId === null ? [] : [walletIntegrationId]),
      ],
      items: [{ name: input.orderNumber, amount: input.amount, quantity: 1 }],
      billing_data: {
        first_name: firstName || 'NA',
        last_name: rest.join(' ') || 'NA',
        email: input.customer.email,
        phone_number: input.customer.phone,
      },
      // For people who look at Paymob's dashboard. Always a new one: after an
      // answer that got lost, the old one may count as used. The page nobody
      // got the address of is harmless.
      special_reference: `${input.idempotencyKey}:${randomUUID().slice(0, 8)}`,
      expiration: Math.max(1, this.opts.deadlineMinutes - 1) * 60,
      notification_url: `${this.opts.publicUrl}/payments/webhooks/paymob`,
      redirection_url: this.opts.returnUrl(input.orderNumber),
    };
    const res = await this.withSecretKey<{
      client_secret: string;
      intention_order_id: number;
    }>('/v1/intention/', body);
    return {
      providerRef: String(res.intention_order_id),
      checkoutUrl:
        `${this.opts.baseUrl}/unifiedcheckout/?publicKey=` +
        `${encodeURIComponent(this.opts.publicKey)}` +
        `&clientSecret=${encodeURIComponent(res.client_secret)}`,
    };
  }

  parseWebhook(req: WebhookRequest): PaymentEvent | null {
    let type: string | undefined;
    let obj: PaymobTransaction;
    try {
      const body = JSON.parse(req.rawBody.toString('utf8')) as {
        type?: string;
        obj?: PaymobTransaction;
      };
      if (!body.obj) {
        throw new Error('no obj');
      }
      ({ type, obj } = body as { type?: string; obj: PaymobTransaction });
    } catch {
      throw new InvalidWebhookSignatureError('unreadable payload');
    }
    const signed = PAYMOB_HMAC_FIELDS.map((path) =>
      String(pick(obj, path)),
    ).join('');
    const expected = hmacHex('sha512', this.opts.hmacSecret, signed);
    if (!safeEqualHex(expected, req.query.hmac)) {
      throw new InvalidWebhookSignatureError();
    }
    return type === 'TRANSACTION' ? this.toEvent(obj) : null;
  }

  /**
   * To the `notification_url` of a payment page comes another shape than the
   * documented one: { hmac, transaction, intention }, nothing in the address
   * (seen in Dec 2026). How its `hmac` is made is not published, and the
   * documented way gives another value. So it is only a doorbell.
   */
  hintIn({ rawBody }: WebhookRequest): string | null {
    let body: {
      obj?: unknown;
      transaction?: { order?: { id?: unknown } | null } | null;
    } | null;
    try {
      body = JSON.parse(rawBody.toString('utf8')) as typeof body;
    } catch {
      return null;
    }
    const id = body?.obj ? undefined : body?.transaction?.order?.id;
    return typeof id === 'number' || typeof id === 'string' ? String(id) : null;
  }

  /** Paymob answers with the LAST transaction of the order. */
  async fetchStatus(providerRef: string): Promise<PaymentEvent | null> {
    const last = await this.withToken<PaymobTransaction>(
      'POST',
      '/api/ecommerce/orders/transaction_inquiry',
      { order_id: providerRef },
    );
    // null: no transaction yet, she did not try to pay.
    return last?.id ? this.toEvent(last) : null;
  }

  /**
   * Asked twice, Paymob would pay twice. So first: how much went back of this
   * payment, says Paymob? The same as in our books: send it. Exactly this
   * refund more: it was sent, and only the answer got lost. Anything else: a
   * person has to look.
   */
  async refund(input: RefundInput): Promise<RefundAnswer> {
    const { providerTransactionId: id, amount, alreadyRefunded } = input;
    const payment = await this.withToken<PaymobTransaction>(
      'GET',
      `/api/acceptance/transactions/${encodeURIComponent(id)}`,
    );
    if (!payment?.id) {
      throw new PaymentProviderError(`paymob has no transaction ${id}`);
    }
    const wentBack = refundedOf(payment);
    if (wentBack === alreadyRefunded + amount) {
      return {
        refundId: null,
        event: {
          eventId: `paymob:refunded:${id}:${wentBack}`,
          providerRef: orderIdOf(payment),
          providerTransactionId: id,
          status: 'refunded',
          amount,
          currency: payment.currency,
          occurredAt: this.now(),
        },
      };
    }
    if (wentBack !== alreadyRefunded) {
      throw new PaymentProviderError(
        `paymob refunded ${wentBack} of ${id}, we know of ${alreadyRefunded}`,
      );
    }
    const refund = await this.withSecretKey<PaymobTransaction>(
      '/api/acceptance/void_refund/refund',
      { transaction_id: Number(id), amount_cents: amount },
    );
    if (!refund.success && !refund.pending) {
      throw new PaymentProviderError(`paymob refused the refund of ${id}`);
    }
    return {
      refundId: String(refund.id),
      ...(refund.success && {
        event: this.refundEvent(refund, id, orderIdOf(payment)),
      }),
    };
  }

  // ---------------------------------------------------------------------------

  private toEvent(obj: PaymobTransaction): PaymentEvent | null {
    const id = String(obj.id);
    // Signed, unlike the two others: a forged "refund" stops here.
    if (obj.has_parent_transaction) {
      const isMoneyBack = obj.is_refund || obj.is_void;
      return isMoneyBack && obj.success && obj.parent_transaction
        ? this.refundEvent(obj, String(obj.parent_transaction), orderIdOf(obj))
        : null;
    }
    const wentBack = obj.is_refunded || obj.is_voided;
    if (wentBack && !obj.is_voided && refundedOf(obj) < obj.amount_cents) {
      return null; // a part: its own transaction tells us which
    }
    const status: PaymentEventStatus = wentBack
      ? 'refunded'
      : obj.success
        ? 'succeeded'
        : obj.pending
          ? 'pending'
          : 'failed';
    const method = obj.source_data?.type;
    return {
      // Paymob has no event id: the transaction id + status identifies it.
      eventId: `paymob:txn:${id}:${status}`,
      providerRef: orderIdOf(obj),
      providerTransactionId: id,
      status,
      amount: obj.amount_cents,
      currency: obj.currency,
      occurredAt: this.timeOf(obj),
      ...((method === 'card' || method === 'wallet') && { method }),
    };
  }

  private refundEvent(
    refund: PaymobTransaction,
    paymentId: string,
    providerRef: string,
  ): PaymentEvent {
    const id = String(refund.id);
    return {
      eventId: `paymob:refund:${id}`,
      providerRef,
      providerTransactionId: paymentId,
      status: 'refunded',
      amount: refund.amount_cents,
      currency: refund.currency,
      occurredAt: this.timeOf(refund),
      refundId: id,
    };
  }

  private now(): Date {
    return new Date(this.opts.now?.() ?? Date.now());
  }

  /**
   * "2026-12-14T10:15:00.000000": of which zone? The documentation doesn't
   * say, and a wrong guess is hours off. We hear it within seconds, so then
   * our own clock is better.
   */
  private timeOf({ created_at: value }: PaymobTransaction): Date {
    if (!/([zZ]|[+-]\d\d:?\d\d)$/.test(value ?? '')) return this.now();
    const date = new Date(value.replace(/(\.\d{3})\d+/, '$1'));
    return Number.isNaN(date.getTime()) ? this.now() : date;
  }

  // ------------------------------------------------------------------- HTTP

  private async withSecretKey<T>(path: string, body: unknown): Promise<T> {
    const res = await this.send('POST', path, body, {
      Authorization: `Token ${this.opts.secretKey}`,
    });
    return this.read<T>(res, path);
  }

  /** null: Paymob doesn't know it (404). */
  private async withToken<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T | null> {
    const ask = async () =>
      this.send(method, path, body, {
        Authorization: `Bearer ${await this.getToken()}`,
      });
    let res = await ask();
    if (res.status === 401) {
      this.token = null;
      res = await ask();
    }
    return res.status === 404 ? null : this.read<T>(res, path);
  }

  private async getToken(): Promise<string> {
    const now = this.now().getTime();
    if (!this.token || this.token.until <= now) {
      const path = '/api/auth/tokens';
      const res = await this.send('POST', path, { api_key: this.opts.apiKey });
      const { token } = await this.read<{ token: string }>(res, path);
      this.token = { value: token, until: now + TOKEN_MS };
    }
    return this.token.value;
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    try {
      return await fetch(`${this.opts.baseUrl}${path}`, {
        method,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        // Never wait forever on a provider: a hung call holds a request open.
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new PaymentProviderError(`paymob unreachable: ${String(error)}`);
    }
  }

  private async read<T>(res: Response, path: string): Promise<T> {
    if (!res.ok) {
      // Don't include the body: it may echo customer data into our logs.
      throw new PaymentProviderError(`paymob ${path} answered ${res.status}`);
    }
    return (await res.json()) as T;
  }
}

function orderIdOf({ order }: PaymobTransaction): string {
  return String(typeof order === 'object' ? order.id : order);
}

function refundedOf(obj: PaymobTransaction): number {
  return Number(obj.refunded_amount_cents ?? 0);
}

function pick(obj: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (o, key) => (o as Record<string, unknown> | undefined)?.[key],
      obj,
    );
}
