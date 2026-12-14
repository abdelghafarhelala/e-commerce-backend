/**
 * One payment ATTEMPT (an order can have several: first card declined,
 * second one works). Events can arrive late and out of order, so a status
 * may only move FORWARD; every update has the allowed "from" statuses in
 * its filter, exactly like order transitions.
 *
 *   created ──► pending ──► succeeded ──► refunded
 *      │           │            ▲
 *      └───────────┴─► failed ──┤   (customer retried the card)
 *                  └─► expired ─┘   (late payment: the money is real)
 */
export enum PaymentStatus {
  Created = 'created',
  Pending = 'pending',
  Succeeded = 'succeeded',
  Failed = 'failed',
  Expired = 'expired',
  Refunded = 'refunded',
}

export const PAYMENT_TRANSITIONS: Record<
  PaymentStatus,
  readonly PaymentStatus[]
> = {
  [PaymentStatus.Created]: [
    PaymentStatus.Pending,
    PaymentStatus.Succeeded,
    PaymentStatus.Failed,
    PaymentStatus.Expired,
  ],
  [PaymentStatus.Pending]: [
    PaymentStatus.Succeeded,
    PaymentStatus.Failed,
    PaymentStatus.Expired,
  ],
  [PaymentStatus.Failed]: [PaymentStatus.Succeeded],
  [PaymentStatus.Expired]: [PaymentStatus.Succeeded],
  [PaymentStatus.Succeeded]: [PaymentStatus.Refunded],
  [PaymentStatus.Refunded]: [],
};

/** Attempts that may still turn into money. */
export const OPEN_PAYMENT_STATUSES = [
  PaymentStatus.Created,
  PaymentStatus.Pending,
] as const;

export function canMovePayment(from: PaymentStatus, to: PaymentStatus) {
  return PAYMENT_TRANSITIONS[from].includes(to);
}

/** Every status `to` may be reached from: goes into the update's filter. */
export function paymentStatusesBefore(to: PaymentStatus): PaymentStatus[] {
  return (Object.keys(PAYMENT_TRANSITIONS) as PaymentStatus[]).filter((from) =>
    canMovePayment(from, to),
  );
}
