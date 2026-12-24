import { isOurFault, type ReturnReason } from './return-state';

/** The parts of an order that decide how much goes back. */
export interface RefundableOrder {
  items: { variant: unknown; quantity: number; lineTotal: number }[];
  subtotal: number;
  couponDiscount: number;
  shippingFee: number;
  /** Old orders have none. */
  giftWrap?: { price: number } | null;
}

/**
 * What she really paid for `count` pieces of one line, in piasters, without
 * the delivery. The coupon was on the whole order, so every line carries its
 * share of it.
 *
 * Shares of money don't divide evenly. So we never round one piece: we take
 * "all up to here" minus "all before", and the pieces always add up to the
 * exact total, whatever order they come back in.
 *
 * `already`: pieces of this line whose money went back before.
 */
export function refundFor(
  order: RefundableOrder,
  variant: string,
  already: number,
  count: number,
): number {
  const index = order.items.findIndex((one) => String(one.variant) === variant);
  const line = order.items[index];
  if (!line || already + count > line.quantity) {
    throw new Error(`no ${count} pieces of ${variant} left to refund`);
  }
  const before = order.items
    .slice(0, index)
    .reduce((sum, { lineTotal }) => sum + lineTotal, 0);
  const couponUpTo = (amount: number) =>
    order.subtotal > 0
      ? Math.round((order.couponDiscount * amount) / order.subtotal)
      : 0;
  const paid =
    line.lineTotal - (couponUpTo(before + line.lineTotal) - couponUpTo(before));
  const upTo = (pieces: number) => Math.floor((paid * pieces) / line.quantity);
  return upTo(already + count) - upTo(already);
}

/** A refund that already happened: pieces that are here again. */
interface ReturnedPieces {
  item: { variant: unknown };
  quantity: number;
  reason: ReturnReason;
}

export const pieces = (list: { quantity: number }[]) =>
  list.reduce((sum, { quantity }) => sum + quantity, 0);

/**
 * All that goes back for these pieces. The delivery and the gift wrap too,
 * but only when with them the WHOLE order came back because of our mistakes.
 */
export function refundWithDelivery(
  order: RefundableOrder,
  before: ReturnedPieces[],
  now: ReturnedPieces,
): number {
  const variant = String(now.item.variant);
  const already = pieces(
    before.filter(({ item }) => String(item.variant) === variant),
  );
  const all = [...before, now];
  const isAllOurFault =
    pieces(all) === pieces(order.items) &&
    all.every(({ reason }) => isOurFault(reason));
  return (
    refundFor(order, variant, already, now.quantity) +
    (isAllOurFault ? order.shippingFee + (order.giftWrap?.price ?? 0) : 0)
  );
}
