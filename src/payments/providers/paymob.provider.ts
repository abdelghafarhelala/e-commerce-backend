import {
  CreatedPayment,
  CreatePaymentInput,
  InvalidWebhookSignatureError,
  PaymentEvent,
  PaymentEventStatus,
  PaymentProvider,
  PaymentProviderError,
  RefundInput,
  WebhookRequest,
} from '../payment-provider';
import { hmacHex, safeEqualHex } from './signature';

/**
 * Paymob (Egypt) adapter: Intention API + Unified Checkout.
 *
 * ⚠️ Written from Paymob's docs as of late 2026. Providers change field
 * names and endpoints: check https://developers.paymob.com before going live,
 * and run one sandbox payment through the tunnel. Every Paymob detail lives
 * in THIS file: the rest of the app only sees PaymentEvent.
 */

/**
 * The transaction-callback HMAC: SHA-512 over these fields of `obj`,
 * values concatenated in THIS order (Paymob does not sign the raw body).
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
  amount_cents: number;
  currency: string;
  created_at: string;
  order: { id: number; merchant_order_id?: string };
  [key: string]: unknown;
}

export interface PaymobOptions {
  secretKey: string;
  publicKey: string;
  hmacSecret: string;
  cardIntegrationId: number;
  baseUrl: string;
  /** Public URL of this API (the tunnel in dev). */
  publicUrl: string;
  /** The page she comes back to, whether she paid or not. */
  returnUrl: (orderNumber: string) => string;
}

export class PaymobPaymentProvider implements PaymentProvider {
  readonly name = 'paymob' as const;

  constructor(private readonly opts: PaymobOptions) {}

  async createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    const [firstName, ...rest] = input.customer.name.trim().split(/\s+/);
    const body = {
      amount: input.amount, // already piasters (Phase 1 decision)
      currency: input.currency,
      payment_methods: [this.opts.cardIntegrationId],
      items: [{ name: input.orderNumber, amount: input.amount, quantity: 1 }],
      billing_data: {
        first_name: firstName || 'NA',
        last_name: rest.join(' ') || 'NA',
        email: input.customer.email,
        phone_number: input.customer.phone,
      },
      // Our reference; Paymob refuses a second intention with the same one,
      // so it doubles as an idempotency guard.
      special_reference: input.idempotencyKey,
      notification_url: `${this.opts.publicUrl}/payments/webhooks/paymob`,
      redirection_url: this.opts.returnUrl(input.orderNumber),
    };
    const res = await this.request<{
      client_secret: string;
      intention_order_id: number;
    }>('POST', '/v1/intention/', body);
    return {
      // Webhooks carry obj.order.id: that's what links them to this attempt.
      providerRef: String(res.intention_order_id),
      checkoutUrl:
        `${this.opts.baseUrl}/unifiedcheckout/?publicKey=` +
        `${encodeURIComponent(this.opts.publicKey)}` +
        `&clientSecret=${encodeURIComponent(res.client_secret)}`,
    };
  }

  parseWebhook(req: WebhookRequest): PaymentEvent {
    let obj: PaymobTransaction;
    try {
      const body = JSON.parse(req.rawBody.toString('utf8')) as {
        obj?: PaymobTransaction;
      };
      if (!body.obj) {
        throw new Error('no obj');
      }
      obj = body.obj;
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
    return this.toEvent(obj);
  }

  async fetchStatus(providerRef: string): Promise<PaymentEvent | null> {
    // We called Paymob ourselves over TLS: no signature to check here.
    try {
      const txn = await this.request<PaymobTransaction>(
        'POST',
        '/api/ecommerce/orders/transaction_inquiry',
        { order_id: Number(providerRef) },
      );
      return txn?.id ? this.toEvent(txn) : null;
    } catch (error) {
      if (error instanceof PaymentProviderError && /404/.test(error.message)) {
        return null; // no transaction yet: the customer hasn't paid
      }
      throw error;
    }
  }

  async refund(input: RefundInput) {
    // Paymob has no idempotency-key header. Our side guarantees one call per
    // order (paid -> refund_pending is atomic), and a second FULL refund of
    // the same transaction is refused by Paymob anyway.
    await this.request('POST', '/api/acceptance/void_refund/refund', {
      transaction_id: Number(input.providerTransactionId),
      amount_cents: input.amount,
    });
    return { refundId: null };
  }

  // ---------------------------------------------------------------------------

  private toEvent(obj: PaymobTransaction): PaymentEvent {
    const status: PaymentEventStatus = obj.is_refunded
      ? 'refunded'
      : obj.success
        ? 'succeeded'
        : obj.pending
          ? 'pending'
          : 'failed';
    return {
      // Paymob has no event id: the transaction id + status identifies it.
      eventId: `paymob:txn:${obj.id}:${status}`,
      providerRef: String(obj.order.id),
      providerTransactionId: String(obj.id),
      status,
      amount: obj.amount_cents,
      currency: obj.currency,
      occurredAt: parseUtc(obj.created_at),
    };
  }

  private async request<T>(method: string, path: string, body: unknown) {
    let res: Response;
    try {
      res = await fetch(`${this.opts.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Token ${this.opts.secretKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        // Never wait forever on a provider: a hung call holds a request open.
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new PaymentProviderError(`paymob unreachable: ${String(error)}`);
    }
    if (!res.ok) {
      // Don't include the body: it may echo customer data into our logs.
      throw new PaymentProviderError(`paymob ${path} answered ${res.status}`);
    }
    return (await res.json()) as T;
  }
}

function pick(obj: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (o, key) => (o as Record<string, unknown> | undefined)?.[key],
      obj,
    );
}

/** Paymob sends "2026-12-14T10:15:00.000000" without a zone: treat it as UTC. */
function parseUtc(value: string): Date {
  const withZone = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`;
  const date = new Date(withZone.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(date.getTime()) ? new Date() : date;
}
