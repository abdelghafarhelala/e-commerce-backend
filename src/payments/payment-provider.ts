/**
 * The PORT: what our app needs from ANY payment provider, in OUR words
 * (amounts in piasters, our status names). Each provider gets an ADAPTER
 * (FakePaymentProvider, PaymobPaymentProvider) that translates.
 * Order and checkout code only ever see this file's types.
 */

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export type ProviderName = 'fake' | 'paymob' | 'xpay';

export type PaymentEventStatus =
  'pending' | 'succeeded' | 'failed' | 'refunded';

/** What she paid with on the provider's page, when it tells us. */
export type PaidWith = 'card' | 'wallet';

export interface CreatePaymentInput {
  /** Our reference, sent to the provider and echoed back. */
  orderNumber: string;
  /** Integer minor units (piasters). */
  amount: number;
  currency: string;
  customer: { name: string; email: string; phone: string };
  /** Same key = same session: the provider must not create two. */
  idempotencyKey: string;
}

export interface CreatedPayment {
  /** The provider's id for this payment session (links webhooks to it). */
  providerRef: string;
  /** Where the customer types the card: the PROVIDER's page, never ours. */
  checkoutUrl: string;
}

export interface WebhookRequest {
  /** The exact bytes received (signatures are computed over bytes). */
  rawBody: Buffer;
  query: Record<string, string | undefined>;
  headers: Record<string, string | string[] | undefined>;
}

/**
 * A number to pay later, at a kiosk or in an app (Fawry). The checkout is
 * over, but the money is not here yet.
 */
export interface Voucher {
  reference: string;
  /** When the number stops working. null: the provider didn't say. */
  expiresAt: Date | null;
}

export interface PaymentEvent {
  /** Unique per event: the deduplication key. */
  eventId: string;
  /**
   * Links the event to our Payment attempt. null when the provider's event
   * doesn't carry it (e.g. XPay refunds): then providerTransactionId does.
   */
  providerRef: string | null;
  providerTransactionId: string | null;
  status: PaymentEventStatus;
  amount: number;
  currency: string;
  occurredAt: Date;
  /** The provider's id of a refund. One payment can have several. */
  refundId?: string | null;
  /** Only with "pending", when she chose to pay later with a number. */
  voucher?: Voucher;
  method?: PaidWith;
}

export interface RefundInput {
  providerTransactionId: string;
  amount: number;
  /**
   * What went back of this payment before, as far as we know. A provider
   * without idempotency keys (Paymob) compares it with its own number.
   */
  alreadyRefunded: number;
  /** A retried refund request must never refund twice. */
  idempotencyKey: string;
}

export interface RefundAnswer {
  /** The provider's id of the refund. */
  refundId: string | null;
  /** Some providers say "done" at once. Else a webhook says it later. */
  event?: PaymentEvent;
}

export interface PaymentProvider {
  readonly name: ProviderName;

  createPayment(input: CreatePaymentInput): Promise<CreatedPayment>;

  /**
   * Verifies the signature and maps the payload. Throws
   * InvalidWebhookSignatureError. null = genuine, but an event type we
   * don't use (answer 200, do nothing).
   */
  parseWebhook(req: WebhookRequest): PaymentEvent | null;

  /**
   * News that nobody can prove (no signature we can check), but that names a
   * payment: its providerRef. Never believed; we ask with fetchStatus. null =
   * not such a message, so parseWebhook reads it.
   */
  hintIn?(req: WebhookRequest): string | null;

  /** Asks the provider directly (reconciliation). null = nothing known yet. */
  fetchStatus(providerRef: string): Promise<PaymentEvent | null>;

  /** All of a payment, or a part. */
  refund(input: RefundInput): Promise<RefundAnswer>;
}

export class InvalidWebhookSignatureError extends Error {
  constructor(reason = 'invalid signature') {
    super(reason);
    this.name = 'InvalidWebhookSignatureError';
  }
}

/** The provider was unreachable or answered with an error. */
export class PaymentProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentProviderError';
  }
}
