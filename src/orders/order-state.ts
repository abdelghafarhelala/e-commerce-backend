/**
 * The order state machine. The ONLY place that says which status changes are
 * allowed. Every status change goes through OrdersService.transition()/cancel,
 * nothing else may set `status`.
 *
 *                 ┌──────────► cancelled ◄──────────┐
 *                 │                ▲                 │
 * pending ──► confirmed ──► processing ──► shipped ──► delivered ──► returned
 *
 * (Phase 4 adds `awaiting_payment` -> `pending` for online payments.)
 */
export enum OrderStatus {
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
}

export const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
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
  OrderStatus.Pending,
  OrderStatus.Confirmed,
];

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}
