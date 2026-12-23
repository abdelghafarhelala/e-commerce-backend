import { discountOf } from './discount';
import {
  computeEffectivePrice,
  DiscountSource,
  effectiveDiscountFor,
} from './pricing';

/**
 * A size and a color a shopper can pick, and whether that very one can be
 * bought. The website's filters (Step 2) ask "blue AND 6-9 months AND in
 * stock" of ONE entry, so three different variants can't answer together.
 */
export interface ProductChoice {
  sizeKey: string | null;
  colorKey: string | null;
  inStock: boolean;
}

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
  /** Active variants with a size or a color from the lists. */
  choices: ProductChoice[];
}
/** As stored: products made before a field was added don't have it. */
export type StoredSummary = Partial<ProductSummary>;

export interface SummaryVariant extends DiscountSource {
  price: number;
  stock: number;
  isActive?: boolean;
  sizeKey?: string | null;
  colorKey?: string | null;
}

/** Always in the same order, so two equal lists look equal. */
function choicesOf(active: SummaryVariant[]): ProductChoice[] {
  const byKeys = new Map<string, ProductChoice>();
  for (const { sizeKey = null, colorKey = null, stock } of active) {
    if (!sizeKey && !colorKey) continue; // no filter could ask for it
    const id = `${sizeKey} ${colorKey}`;
    const inStock = stock > 0 || (byKeys.get(id)?.inStock ?? false);
    byKeys.set(id, { sizeKey, colorKey, inStock });
  }
  return [...byKeys.keys()].sort().map((id) => byKeys.get(id)!);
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
    choices: choicesOf(active),
  };
}

/** True when two summaries say the same thing (the nightly check). */
export function sameSummary(a: StoredSummary, b: StoredSummary): boolean {
  return (
    (a.minPrice ?? null) === (b.minPrice ?? null) &&
    (a.maxPrice ?? null) === (b.maxPrice ?? null) &&
    Boolean(a.inStock) === Boolean(b.inStock) &&
    Boolean(a.hasDiscount) === Boolean(b.hasDiscount) &&
    sameChoices(a.choices ?? [], b.choices ?? [])
  );
}

const sameChoices = (a: ProductChoice[], b: ProductChoice[]) =>
  a.length === b.length &&
  a.every(
    (one, i) =>
      one.sizeKey === b[i].sizeKey &&
      one.colorKey === b[i].colorKey &&
      one.inStock === b[i].inStock,
  );
