/**
 * One request to exchange or return ONE line of an order.
 *
 *   requested ──► approved ──► received
 *       │  │          │
 *       │  └──────────┴──► rejected     (we say why)
 *       └──► cancelled                  (she changed her mind)
 *
 * - approved: an exchange takes the new piece out of the stock.
 * - received: the old piece is here. Back to the stock if it can be sold
 *   again, and only now the money goes back.
 */
export enum ReturnStatus {
  Requested = 'requested',
  Approved = 'approved',
  Received = 'received',
  Rejected = 'rejected',
  Cancelled = 'cancelled',
}

export enum ReturnKind {
  Exchange = 'exchange',
  Refund = 'refund',
}

export enum ReturnReason {
  TooSmall = 'too_small',
  TooBig = 'too_big',
  ChangedMind = 'changed_mind',
  Broken = 'broken',
  NotAsShown = 'not_as_shown',
}

/** Our mistake: more days, and she never pays the courier. */
const OUR_FAULT: readonly ReturnReason[] = [
  ReturnReason.Broken,
  ReturnReason.NotAsShown,
];
export const isOurFault = (reason: ReturnReason) => OUR_FAULT.includes(reason);

/** These pieces are not taken: she can ask again. */
export const RETURN_OVER: readonly ReturnStatus[] = [
  ReturnStatus.Rejected,
  ReturnStatus.Cancelled,
];

/** Where the money of a refund is. */
export enum RefundStatus {
  /** Not decided yet, or an exchange. */
  None = 'none',
  /** Card: the payment company was asked. Cash: somebody must give it. */
  Pending = 'pending',
  Done = 'done',
}
export enum RefundVia {
  Card = 'card',
  Cash = 'cash',
}

/** Egyptian law 181 of 2018, article 21: broken, or not what she ordered. */
export const FAULT_DAYS = 30;

const DAY_MS = 86_400_000;

/** Until when she can ask. null: it didn't arrive (yet). */
export function askUntil(
  statusHistory: { to: string; at: Date }[],
  days: number,
): Date | null {
  const arrived = statusHistory.findLast(({ to }) => to === 'delivered');
  return arrived ? new Date(arrived.at.getTime() + days * DAY_MS) : null;
}
