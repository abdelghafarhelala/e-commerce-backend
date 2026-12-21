import { discountOf, type StoredDiscount } from './discount';
import { DiscountType } from './enums/discount-type.enum';

/**
 * The ONE place that turns a price + discounts into what the customer pays.
 * Used by the products API and the cart, so they can never disagree.
 * All amounts are integers in minor units (piasters).
 */

/** A product or variant, with its discount stored in either shape. */
export type DiscountSource = StoredDiscount;

/** The API shape of a discount (also what an order snapshot keeps). */
export type ResolvedDiscount = {
  discountType: DiscountType | null;
  discountValue: number | null;
};

export function resolveDiscount(source: DiscountSource): ResolvedDiscount {
  const discount = discountOf(source);
  return {
    discountType: discount?.type ?? null,
    discountValue: discount?.value ?? null,
  };
}

/** A variant's own discount wins; otherwise the product's discount applies. */
export function effectiveDiscountFor(
  variant: DiscountSource,
  product: DiscountSource,
): ResolvedDiscount {
  return resolveDiscount(discountOf(variant) ? variant : product);
}

/**
 * Rounding rule (business decision): the percentage cut is floored, so the
 * customer pays any leftover fraction of a piaster.
 */
export function computeEffectivePrice(
  price: number,
  discount: ResolvedDiscount,
): number {
  // Stryker disable next-line ConditionalExpression: an "equivalent mutant".
  // Dropping only the `discountValue == null` half changes nothing: with no
  // value, both formulas below treat null as 0 and return the full price.
  if (discount.discountType == null || discount.discountValue == null) {
    return price;
  }
  if (discount.discountType === DiscountType.Amount) {
    return Math.max(0, price - discount.discountValue);
  }
  const cut = Math.floor((price * discount.discountValue) / 100);
  return Math.max(0, price - cut);
}
