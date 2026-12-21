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
 *   1. EXPAND (this version): write BOTH shapes, read the new one first,
 *      else the old one. Old and new servers can run side by side.
 *   2. MIGRATE: a migration fills `discount` on every old document.
 *   3. CONTRACT: write and read only `discount`; a migration removes the
 *      old fields.
 *
 * The API is a separate contract and does NOT change: requests and
 * responses keep discountType / discountValue (toJSON adds them back).
 */
export interface Discount {
  type: DiscountType;
  value: number;
}

/** A document as it may be stored, in either shape. */
export interface StoredDiscount {
  discount?: Discount | null;
  discountType?: DiscountType | null;
  discountValue?: number | null;
}

/** Reads a stored discount: the new shape first, else the old one. */
export function discountOf(doc: StoredDiscount): Discount | null {
  if (doc.discount !== undefined) {
    return doc.discount?.type != null && doc.discount.value != null
      ? { type: doc.discount.type, value: doc.discount.value }
      : null;
  }
  // A document saved before the expand deploy.
  return doc.discountType != null && doc.discountValue != null
    ? { type: doc.discountType, value: doc.discountValue }
    : null;
}

/** What to WRITE for a discount (null = none): both shapes while expanding. */
export function discountFields(
  type: DiscountType | null | undefined,
  value: number | null | undefined,
): Required<StoredDiscount> {
  const discount = type != null && value != null ? { type, value } : null;
  return {
    discount,
    discountType: discount?.type ?? null,
    discountValue: discount?.value ?? null,
  };
}

/** The fields to load when a query needs the discount (a projection). */
export const DISCOUNT_PROJECTION = {
  discount: 1,
  discountType: 1,
  discountValue: 1,
} as const;

/**
 * toJSON: the API shows discountType / discountValue, whatever the stored
 * shape. (Removing them from the API would break the app: a separate,
 * later decision with its own expand -> contract.)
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
