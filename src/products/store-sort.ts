import { Types } from 'mongoose';
import { invalidCursor } from '../common/pagination/cursor';

/**
 * The orders a shopper can ask for. Not the admin's ProductSort: sorting by
 * stock would tell everybody how much we have.
 */
export enum StoreSort {
  Newest = 'newest',
  PriceAsc = 'price_asc',
  PriceDesc = 'price_desc',
}
export type PriceSort = StoreSort.PriceAsc | StoreSort.PriceDesc;

/**
 * One index serves both, read from either end. So for equal prices the
 * newest is first in "cheapest first", and last in the other one.
 */
export const PRICE_ORDER = {
  [StoreSort.PriceAsc]: { minPrice: 1, _id: -1 },
  [StoreSort.PriceDesc]: { minPrice: -1, _id: 1 },
} as const;
/** The ones with nothing for sale have no price. They come last, in both. */
export const UNPRICED_ORDER = { minPrice: 1, _id: -1 } as const;

/** The last product of a page. `price` null: it had none. */
export interface PriceCursor {
  price: number | null;
  id: Types.ObjectId;
}

/** With its order inside: a bookmark of another order would skip products. */
export const encodePriceCursor = (
  sort: PriceSort,
  { price, id }: PriceCursor,
): string =>
  Buffer.from(
    JSON.stringify({ v: 1, s: sort, p: price, i: id.toHexString() }),
  ).toString('base64url');

/** Throws 400 INVALID_CURSOR for anything we did not make for this order. */
export function decodePriceCursor(raw: string, sort: PriceSort): PriceCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalidCursor();
  const { v, s, p, i } = parsed as Record<string, unknown>;
  if (
    v !== 1 ||
    s !== sort ||
    !(p === null || Number.isSafeInteger(p)) ||
    typeof i !== 'string' ||
    !/^[0-9a-f]{24}$/.test(i)
  ) {
    throw invalidCursor();
  }
  return { price: p as number | null, id: new Types.ObjectId(i) };
}

/**
 * The products with a price, after the bookmark. A range, so MongoDB can jump
 * to it in the index, and a tie-breaker for equal prices (see cursorFilter).
 */
export function pricedAfter(
  sort: PriceSort,
  after: { price: number; id: Types.ObjectId } | undefined,
): Record<string, unknown> {
  if (!after) return { minPrice: { $gte: 0 } };
  const { price, id } = after;
  return sort === StoreSort.PriceAsc
    ? {
        minPrice: { $gte: price },
        $or: [{ minPrice: { $gt: price } }, { _id: { $lt: id } }],
      }
    : {
        minPrice: { $gte: 0, $lte: price },
        $or: [{ minPrice: { $lt: price } }, { _id: { $gt: id } }],
      };
}

/** The products without a price, after the bookmark if it is one of them. */
export const unpricedAfter = (
  after: PriceCursor | undefined,
): Record<string, unknown> => ({
  minPrice: null,
  ...(after?.price === null && { _id: { $lt: after.id } }),
});
