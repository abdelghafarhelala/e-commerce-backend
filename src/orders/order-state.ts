/**
 * The order state machine. The ONLY place that says which status changes are
 * allowed. Every status change goes through OrdersService.transition()/cancel,
 * nothing else may set `status`.
 *
 *                 ┌──────────► cancelled ◄──────────┐
 *                 │                ▲                 │
 * pending ──► confirmed ──► processing ──► shipped ──► delivered ──► returned
 *
 * Card orders start one step earlier (Phase 4):
 *
 * awaiting_payment ──► pending ──► ...      (paid in time: only a PAYMENT does this)
 *        └───────────► cancelled            (deadline passed / customer gave up)
 */
export enum OrderStatus {
  AwaitingPayment = 'awaiting_payment',
  Pending = 'pending',
  Confirmed = 'confirmed',
  Processing = 'processing',
  Shipped = 'shipped',
  Delivered = 'delivered',
  Cancelled = 'cancelled',
  Returned = 'returned',
}

export enum PaymentMethod {
  CashOnDelivery = 'cod',
  Card = 'card',
}

/** Money, separate from the delivery status: a cancelled order can still be "paid". */
export enum OrderPaymentStatus {
  Unpaid = 'unpaid',
  Paid = 'paid',
  RefundPending = 'refund_pending',
  Refunded = 'refunded',
}

export const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  [OrderStatus.AwaitingPayment]: [OrderStatus.Pending, OrderStatus.Cancelled],
  [OrderStatus.Pending]: [OrderStatus.Confirmed, OrderStatus.Cancelled],
  [OrderStatus.Confirmed]: [OrderStatus.Processing, OrderStatus.Cancelled],
  [OrderStatus.Processing]: [OrderStatus.Shipped, OrderStatus.Cancelled],
  [OrderStatus.Shipped]: [OrderStatus.Delivered],
  [OrderStatus.Delivered]: [OrderStatus.Returned],
  [OrderStatus.Cancelled]: [],
  [OrderStatus.Returned]: [],
};

/** A customer may cancel their own order only before it is being prepared. */
export const CUSTOMER_CANCELLABLE: readonly OrderStatus[] = [
  OrderStatus.AwaitingPayment,
  OrderStatus.Pending,
  OrderStatus.Confirmed,
];

/** Nothing more happens to these by itself. The rest are on their way. */
export const PAST_STATUSES: readonly OrderStatus[] = [
  OrderStatus.Delivered,
  OrderStatus.Cancelled,
  OrderStatus.Returned,
];

/** Only a verified payment may make these moves, never an admin's click. */
export const PAYMENT_ONLY_TRANSITIONS: readonly [OrderStatus, OrderStatus][] = [
  [OrderStatus.AwaitingPayment, OrderStatus.Pending],
];

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** statusHistory reason written by the payment-deadline job. */
export const DEADLINE_REASON = 'payment deadline passed';

/** Not sales: cancelled orders, and card orders still waiting to be paid. */
export const NOT_SALES: readonly OrderStatus[] = [
  OrderStatus.Cancelled,
  OrderStatus.AwaitingPayment,
];
