import type { ConfigService } from '@nestjs/config';

/**
 * The order total, in ONE place (the cart, the coupon preview and checkout
 * all use it, so the app never shows a total that checkout then refuses).
 *
 *   subtotal (after product discounts)
 *   - coupon discount
 *   + shipping (free when what's left reaches the threshold: decision 2)
 *   = total
 */
export interface ShippingRules {
  shippingFee: number;
  freeShippingThreshold: number;
}

/** From the settings, the same for the cart, the coupon preview and checkout. */
export const shippingRules = (config: ConfigService): ShippingRules => ({
  shippingFee: Number(config.getOrThrow('SHIPPING_FEE')),
  freeShippingThreshold: Number(config.getOrThrow('FREE_SHIPPING_THRESHOLD')),
});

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
): Totals {
  const afterCoupon = subtotal - couponDiscount;
  const shippingFee =
    afterCoupon >= rules.freeShippingThreshold ? 0 : rules.shippingFee;
  return {
    subtotal,
    couponDiscount,
    shippingFee,
    total: afterCoupon + shippingFee,
  };
}
