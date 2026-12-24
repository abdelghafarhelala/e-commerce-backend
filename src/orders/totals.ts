/**
 * The order total, in ONE place (the cart, the coupon preview and checkout
 * all use it, so the app never shows a total that checkout then refuses).
 *
 *   subtotal (after product discounts)
 *   - coupon discount
 *   + shipping (free when what's left reaches the threshold: decision 2)
 *   + gift wrap (never counts for the free shipping)
 *   = total
 */
export interface ShippingRules {
  shippingFee: number;
  /** null: never free. */
  freeShippingThreshold: number | null;
}

export interface Totals {
  subtotal: number;
  couponDiscount: number;
  shippingFee: number;
  total: number;
}

export function computeTotals(
  subtotal: number,
  couponDiscount: number,
  rules: ShippingRules,
  giftWrap = 0,
): Totals {
  const afterCoupon = subtotal - couponDiscount;
  const isFree =
    rules.freeShippingThreshold !== null &&
    afterCoupon >= rules.freeShippingThreshold;
  const shippingFee = isFree ? 0 : rules.shippingFee;
  return {
    subtotal,
    couponDiscount,
    shippingFee,
    total: afterCoupon + shippingFee + giftWrap,
  };
}
