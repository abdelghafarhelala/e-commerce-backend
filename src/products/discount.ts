import { DiscountType } from './enums/discount-type.enum';

/**
 * Phase 9, Step 5: where a product's or variant's discount is STORED.
 *
 *   before:  { discountType: 'percentage', discountValue: 10 }
 *   after:   { discount: { type: 'percentage', value: 10 } }
 *
 * Changed with no downtime, in three deploys. This file is the ONLY place
 * that knows the stored shape; everything else asks it.
 *
 *   1. EXPAND: write BOTH shapes, read the new one first, else the old one.
 *   2. MIGRATE: a migration filled `discount` on every old document.
 *   3. CONTRACT (this version): write and read only `discount`; a
 *      migration removes the old fields.
 *
 * The API is a separate contract and does NOT change: requests and
 * responses keep discountType / discountValue (toJSON adds them back).
 */
export interface Discount {
  type: DiscountType;
  value: number;
}

/** A product or variant as stored. */
export interface StoredDiscount {
  discount?: Discount | null;
}

/** Reads a stored discount (null = none). */
export function discountOf(doc: StoredDiscount): Discount | null {
  return doc.discount?.type != null && doc.discount.value != null
    ? { type: doc.discount.type, value: doc.discount.value }
    : null;
}

/** What to WRITE for a discount (null = none). */
export function discountFields(
  type: DiscountType | null | undefined,
  value: number | null | undefined,
): Required<StoredDiscount> {
  return { discount: type != null && value != null ? { type, value } : null };
}

/** The fields to load when a query needs the discount (a projection). */
export const DISCOUNT_PROJECTION = { discount: 1 } as const;

/**
 * toJSON: the API shows discountType / discountValue, as it always did.
 * (Removing them from the API would break the app: a separate, later
 * decision with its own expand -> contract.)
 */
export function discountForApi(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  const discount = discountOf(ret);
  ret.discountType = discount?.type ?? null;
  ret.discountValue = discount?.value ?? null;
  delete ret.discount;
  return ret;
}
