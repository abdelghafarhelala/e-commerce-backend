import { DiscountType } from './enums/discount-type.enum';

/**
 * The ONE place that turns a price + discounts into what the customer pays.
 * Used by the products API and the cart, so they can never disagree.
 * All amounts are integers in minor units (piasters).
 */

export type DiscountSource = {
  discountType?: DiscountType | null;
  discountValue?: number | null;
};

export type ResolvedDiscount = {
  discountType: DiscountType | null;
  discountValue: number | null;
};

export function resolveDiscount(source: DiscountSource): ResolvedDiscount {
  if (source.discountType == null || source.discountValue == null) {
    return { discountType: null, discountValue: null };
  }
  return {
    discountType: source.discountType,
    discountValue: source.discountValue,
  };
}

/** A variant's own discount wins; otherwise the product's discount applies. */
export function effectiveDiscountFor(
  variant: DiscountSource,
  product: DiscountSource,
): ResolvedDiscount {
  return resolveDiscount(variant.discountType != null ? variant : product);
}

/**
 * Rounding rule (business decision): the percentage cut is floored, so the
 * customer pays any leftover fraction of a piaster.
 */
export function computeEffectivePrice(
  price: number,
  discount: ResolvedDiscount,
): number {
  if (discount.discountType == null || discount.discountValue == null) {
    return price;
  }
  if (discount.discountType === DiscountType.Amount) {
    return Math.max(0, price - discount.discountValue);
  }
  const cut = Math.floor((price * discount.discountValue) / 100);
  return Math.max(0, price - cut);
}
