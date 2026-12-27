import {
  CreatedPayment,
  CreatePaymentInput,
  InvalidWebhookSignatureError,
  PaymentEvent,
  PaymentEventStatus,
  PaymentProvider,
  PaymentProviderError,
  RefundInput,
  Voucher,
  WebhookRequest,
} from '../payment-provider';
import { hmacHex, safeEqualHex } from './signature';

/**
 * XPay (Egypt) adapter, written from https://docs.xpay.app (Dec 2026).
 *
 * - Hosted Checkout Session: POST /checkout/sessions -> `url`.
 *   Our providerRef is the session id (cs_...).
 * - Webhooks: `XPay-Signature: t=<unix>,v1=<hex>` =
 *   HMAC-SHA256(whsec, `${t}.${rawBody}`), max 5 minutes old.
 * - Pay only when paymentStatus === 'paid' ("complete" alone can be an
 *   unpaid Fawry reference).
 * - Fawry: the session is complete but unpaid, and carries the number she
 *   pays later. Then async_payment_succeeded or async_payment_failed comes.
 * - Refunds: POST /refunds by paymentIntentId, with an Idempotency-Key.
 *   Refund events carry no session id, so they're matched by payment intent.
 */

const SIGNATURE_TOLERANCE_SECONDS = 300;

interface XPaySession {
  id: string;
  status: 'open' | 'complete' | 'expired';
  paymentStatus: 'paid' | 'unpaid' | 'no_payment_required';
  currency: string;
  amountTotal: number;
  url?: string;
  paymentIntentId?: string | null;
  paymentIntent?: {
    nextAction?: {
      displayVoucherDetails?: {
        reference?: string | number;
        expiresAt?: string | null;
      } | null;
    } | null;
  } | null;
}

interface XPayRefund {
  id: string;
  status: string;
  amount: number;
  currency: string;
  paymentIntentId?: string | null;
}

interface XPayEvent {
  id: string;
  type: string;
  created: string;
  data: { object: Record<string, unknown> };
}

export interface XPayOptions {
  /** sk_test_... (or a restricted rk_... key with the needed permissions). */
  secretKey: string;
  /** whsec_... of the webhook endpoint. */
  webhookSecret: string;
  baseUrl: string;
  /** The page she comes back to, whether she paid or not. */
  returnUrl: (orderNumber: string) => string;
  /** Where "back" goes: she left without paying. Default: the same page. */
  cancelUrl?: (orderNumber: string) => string;
  /**
   * Our payment deadline. The XPay page closes 1 minute earlier, so nobody
   * can pay after we released the stock (config guarantees >= 31).
   */
  deadlineMinutes: number;
  /**
   * What XPay's page offers. Each one must be on in XPay's own settings too,
   * or XPay refuses the whole session.
   */
  methods: string[];
  /** Clock, replaceable in tests. */
  now?: () => number;
}

export class XPayPaymentProvider implements PaymentProvider {
  readonly name = 'xpay' as const;

  constructor(private readonly opts: XPayOptions) {}

  async createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    const session = await this.request<XPaySession>(
      'POST',
      '/checkout/sessions',
      {
        mode: 'payment',
        currency: input.currency,
        lineItems: [
          {
            quantity: 1,
            priceData: {
              currency: input.currency,
              unitAmount: input.amount, // piasters ("smallest currency unit")
              productData: { name: `Order ${input.orderNumber}` },
            },
          },
        ],
        customerDetails: {
          name: input.customer.name,
          email: input.customer.email,
          phone: input.customer.phone,
        },
        afterCompletion: {
          type: 'redirect',
          redirect: { url: this.opts.returnUrl(input.orderNumber) },
        },
        cancelUrl: (this.opts.cancelUrl ?? this.opts.returnUrl)(
          input.orderNumber,
        ),
        paymentMethodTypes: this.opts.methods,
        metadata: { orderNumber: input.orderNumber },
        // XPay's minimum is 30.
        expiresAfterMinutes: Math.max(30, this.opts.deadlineMinutes - 1),
      },
      input.idempotencyKey,
    );
    if (!session.url) {
      throw new PaymentProviderError('xpay session has no url');
    }
    return { providerRef: session.id, checkoutUrl: session.url };
  }

  parseWebhook(req: WebhookRequest): PaymentEvent | null {
    const header = req.headers['xpay-signature'];
    const parts = Object.fromEntries(
      String(Array.isArray(header) ? header[0] : (header ?? ''))
        .split(',')
        .map((kv) => kv.trim().split('=') as [string, string]),
    ) as { t?: string; v1?: string };
    const t = Number(parts.t);
    if (!parts.t || !Number.isFinite(t) || !parts.v1) {
      throw new InvalidWebhookSignatureError('missing XPay-Signature');
    }
    // The timestamp is INSIDE the signed string, so it can't be changed:
    // an attacker who captured an old webhook can't replay it later.
    const age = Math.abs(this.nowSeconds() - t);
    if (age > SIGNATURE_TOLERANCE_SECONDS) {
      throw new InvalidWebhookSignatureError('timestamp too old');
    }
    const signed = Buffer.concat([Buffer.from(`${parts.t}.`), req.rawBody]);
    const expected = hmacHex('sha256', this.opts.webhookSecret, signed);
    if (!safeEqualHex(expected, parts.v1)) {
      throw new InvalidWebhookSignatureError();
    }
    const event = JSON.parse(req.rawBody.toString('utf8')) as XPayEvent;
    return this.toEvent(event);
  }

  async fetchStatus(providerRef: string): Promise<PaymentEvent | null> {
    const session = await this.request<XPaySession>(
      'GET',
      `/checkout/sessions/${encodeURIComponent(providerRef)}`,
    );
    return this.fromSession(
      session,
      sessionStatus(session),
      `xpay:session:${session.id}`,
      new Date(this.opts.now?.() ?? Date.now()),
    );
  }

  async refund(input: RefundInput) {
    const refund = await this.request<Partial<XPayRefund>>(
      'POST',
      '/refunds',
      {
        paymentIntentId: input.providerTransactionId,
        amount: input.amount,
        reason: 'requested_by_customer',
      },
      input.idempotencyKey,
    );
    return { refundId: refund.id ?? null };
  }

  // ---------------------------------------------------------------------------

  private toEvent(event: XPayEvent): PaymentEvent | null {
    const occurredAt = new Date(event.created);
    const object = event.data?.object ?? {};
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const session = object as unknown as XPaySession;
        const status =
          session.paymentStatus === 'paid' ? 'succeeded' : 'pending';
        return this.fromSession(session, status, event.id, occurredAt);
      }
      case 'checkout.session.async_payment_failed':
      case 'checkout.session.expired':
        return this.fromSession(
          object as unknown as XPaySession,
          'failed',
          event.id,
          occurredAt,
        );
      case 'refund.created':
      case 'refund.updated': {
        const refund = object as unknown as XPayRefund;
        if (refund.status !== 'succeeded' || !refund.paymentIntentId) {
          return null; // not final yet: wait for the update
        }
        return {
          eventId: event.id,
          providerRef: null,
          providerTransactionId: refund.paymentIntentId,
          status: 'refunded',
          amount: refund.amount,
          currency: refund.currency.toUpperCase(),
          occurredAt,
          refundId: refund.id,
        };
      }
      default:
        return null; // an event type we don't use
    }
  }

  private fromSession(
    session: XPaySession,
    status: PaymentEventStatus,
    eventId: string,
    occurredAt: Date,
  ): PaymentEvent {
    const voucher = status === 'pending' ? voucherOf(session) : null;
    return {
      eventId,
      providerRef: session.id,
      providerTransactionId: session.paymentIntentId ?? null,
      status,
      amount: session.amountTotal,
      currency: session.currency.toUpperCase(),
      occurredAt,
      ...(voucher && { voucher }),
    };
  }

  private nowSeconds(): number {
    return Math.floor((this.opts.now?.() ?? Date.now()) / 1000);
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.opts.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.opts.secretKey}`,
          'Content-Type': 'application/json',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        // Never wait forever on a provider.
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new PaymentProviderError(`xpay unreachable: ${String(error)}`);
    }
    if (!res.ok) {
      // Only XPay's error code, never the body: it may echo customer data.
      const code = await res
        .json()
        .then((b: { error?: { code?: string } }) => b?.error?.code ?? '')
        .catch(() => '');
      throw new PaymentProviderError(
        `xpay ${method} ${path} answered ${res.status} ${code}`.trim(),
      );
    }
    return (await res.json()) as T;
  }
}

/** A session read directly (reconciliation). */
function sessionStatus(session: XPaySession): PaymentEventStatus {
  if (session.paymentStatus === 'paid') {
    return 'succeeded';
  }
  return session.status === 'expired' ? 'failed' : 'pending';
}

/** The Fawry number of a session that waits for its money. */
function voucherOf(session: XPaySession): Voucher | null {
  const details = session.paymentIntent?.nextAction?.displayVoucherDetails;
  if (!details?.reference) {
    return null;
  }
  const expiresAt = new Date(details.expiresAt ?? NaN);
  return {
    reference: String(details.reference),
    expiresAt: Number.isNaN(expiresAt.getTime()) ? null : expiresAt,
  };
}
