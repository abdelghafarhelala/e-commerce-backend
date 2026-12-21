import { discountOf } from './discount';
import {
  computeEffectivePrice,
  DiscountSource,
  effectiveDiscountFor,
} from './pricing';

/**
 * A copy of a product's variants, saved ON the product (Phase 6, Step 5),
 * so the storefront filters read products only, with an index, instead of
 * joining every product with all its variants.
 *
 * The price is the one the shopper SEES: after discount, cheapest active
 * variant = the "from" price on the product card. The price filter matches
 * on minPrice (a business decision, see docs/phase-6-performance.md).
 */
export interface ProductSummary {
  /** Cheapest active variant, after discount. null = no active variant. */
  minPrice: number | null;
  /** Most expensive active variant, after discount. */
  maxPrice: number | null;
  /** At least one active variant has stock. */
  inStock: boolean;
  /** The product, or at least one active variant, has a discount. */
  hasDiscount: boolean;
}

export interface SummaryVariant extends DiscountSource {
  price: number;
  stock: number;
  isActive?: boolean;
}

/** The ONE place that computes the summary. Pure: easy to test. */
export function computeProductSummary(
  product: DiscountSource,
  variants: SummaryVariant[],
): ProductSummary {
  const active = variants.filter((v) => v.isActive !== false);
  const prices = active.map((v) =>
    computeEffectivePrice(v.price, effectiveDiscountFor(v, product)),
  );
  return {
    minPrice: prices.length ? Math.min(...prices) : null,
    maxPrice: prices.length ? Math.max(...prices) : null,
    inStock: active.some((v) => v.stock > 0),
    hasDiscount:
      discountOf(product) != null || active.some((v) => discountOf(v) != null),
  };
}

/** True when two summaries say the same thing (the nightly check). */
export function sameSummary(a: ProductSummary, b: ProductSummary): boolean {
  return (
    (a.minPrice ?? null) === (b.minPrice ?? null) &&
    (a.maxPrice ?? null) === (b.maxPrice ?? null) &&
    Boolean(a.inStock) === Boolean(b.inStock) &&
    Boolean(a.hasDiscount) === Boolean(b.hasDiscount)
  );
}
