import { randomUUID } from 'node:crypto';
import {
  CreatedPayment,
  CreatePaymentInput,
  InvalidWebhookSignatureError,
  PaidWith,
  PaymentEvent,
  PaymentEventStatus,
  PaymentProvider,
  PaymentProviderError,
  RefundAnswer,
  RefundInput,
  Voucher,
  WebhookRequest,
} from '../payment-provider';
import { hmacHex, safeEqualHex } from './signature';

const SIGNATURE_HEADER = 'x-fake-signature';

/**
 * A provider that lives in memory. Tests (and local dev without a Paymob
 * account) use it: no network, no secrets, and helpers to play "the
 * provider": sign a webhook, set what fetchStatus answers, fail a call.
 *
 * It signs like Stripe does: HMAC-SHA256 over the RAW body bytes.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'fake' as const;

  private readonly sessions = new Map<string, CreatedPayment>();
  private readonly statuses = new Map<string, PaymentEvent>();
  private failCreates = 0;
  private failRefunds = 0;
  /** Every refund the provider accepted, deduplicated by idempotency key. */
  readonly refunds = new Map<string, RefundInput>();
  /** How often we were asked for a refund, repeated ones too. */
  refundsAsked = 0;
  /** Like Paymob: the answer to a refund already says that it is done. */
  confirmsRefundsAtOnce = false;
  /** How many times createPayment really created a session. */
  createdCount = 0;

  constructor(
    private readonly opts: { webhookSecret: string; publicUrl: string },
  ) {}

  createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    if (this.failCreates > 0) {
      this.failCreates--;
      return Promise.reject(new PaymentProviderError('fake provider is down'));
    }
    const existing = this.sessions.get(input.idempotencyKey);
    if (existing) {
      return Promise.resolve(existing);
    }
    const providerRef = `fake_${randomUUID()}`;
    const created = {
      providerRef,
      checkoutUrl: `${this.opts.publicUrl}/fake-checkout/${providerRef}`,
    };
    this.sessions.set(input.idempotencyKey, created);
    this.createdCount++;
    return Promise.resolve(created);
  }

  parseWebhook(req: WebhookRequest): PaymentEvent {
    const expected = hmacHex('sha256', this.opts.webhookSecret, req.rawBody);
    if (!safeEqualHex(expected, req.headers[SIGNATURE_HEADER])) {
      throw new InvalidWebhookSignatureError();
    }
    const body = JSON.parse(req.rawBody.toString('utf8')) as Omit<
      PaymentEvent,
      'occurredAt' | 'voucher'
    > & {
      occurredAt: string;
      voucher?: { reference: string; expiresAt: string | null };
    };
    const { voucher, ...rest } = body;
    return {
      ...rest,
      occurredAt: new Date(body.occurredAt),
      ...(voucher && {
        voucher: {
          reference: voucher.reference,
          expiresAt: voucher.expiresAt ? new Date(voucher.expiresAt) : null,
        },
      }),
    };
  }

  fetchStatus(providerRef: string): Promise<PaymentEvent | null> {
    return Promise.resolve(this.statuses.get(providerRef) ?? null);
  }

  refund(input: RefundInput): Promise<RefundAnswer> {
    this.refundsAsked++;
    if (this.failRefunds > 0) {
      this.failRefunds--;
      return Promise.reject(new PaymentProviderError('fake provider is down'));
    }
    if (!this.refunds.has(input.idempotencyKey)) {
      this.refunds.set(input.idempotencyKey, input);
    }
    const refundId = `re_${input.idempotencyKey}`;
    return Promise.resolve({
      refundId,
      ...(this.confirmsRefundsAtOnce && {
        event: {
          eventId: `evt_${refundId}`,
          providerRef: null,
          providerTransactionId: input.providerTransactionId,
          status: 'refunded' as const,
          amount: input.amount,
          currency: 'EGP',
          occurredAt: new Date(),
          refundId,
        },
      }),
    });
  }

  // ------------------------------------------------- test helpers ("be the provider")

  failNextCreate(times = 1): void {
    this.failCreates = times;
  }

  failNextRefund(times = 1): void {
    this.failRefunds = times;
  }

  /** What fetchStatus answers for this payment (reconciliation tests). */
  setStatus(
    providerRef: string,
    status: PaymentEventStatus,
    amount: number,
    voucher?: Voucher,
  ): void {
    this.statuses.set(
      providerRef,
      this.event({ providerRef, status, amount, voucher }),
    );
  }

  /** A signed webhook request, exactly as the provider would send it. */
  webhook(e: {
    providerRef: string;
    status: PaymentEventStatus;
    amount: number;
    currency?: string;
    eventId?: string;
    transactionId?: string;
    refundId?: string;
    voucher?: Voucher;
    method?: PaidWith;
  }): { rawBody: Buffer; headers: Record<string, string> } {
    const rawBody = Buffer.from(JSON.stringify(this.event(e)));
    return {
      rawBody,
      headers: {
        'content-type': 'application/json',
        [SIGNATURE_HEADER]: hmacHex('sha256', this.opts.webhookSecret, rawBody),
      },
    };
  }

  private event(e: {
    providerRef: string;
    status: PaymentEventStatus;
    amount: number;
    currency?: string;
    eventId?: string;
    transactionId?: string;
    refundId?: string;
    voucher?: Voucher;
    method?: PaidWith;
  }): PaymentEvent {
    return {
      eventId: e.eventId ?? `evt_${randomUUID()}`,
      providerRef: e.providerRef,
      providerTransactionId:
        e.transactionId ?? `txn_${e.providerRef.replace(/^fake_/, '')}`,
      status: e.status,
      amount: e.amount,
      currency: e.currency ?? 'EGP',
      occurredAt: new Date(),
      ...(e.refundId && { refundId: e.refundId }),
      ...(e.voucher && { voucher: e.voucher }),
      ...(e.method && { method: e.method }),
    };
  }
}
