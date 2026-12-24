export const CART_MAX_LINES = 50;
export const CART_MAX_QUANTITY_PER_LINE = 99;
/** "Only 2 left" from here down. Above it, the stock stays our business. */
export const CART_LAST_ONES = 3;

const DAY_MS = 24 * 60 * 60 * 1000;
export const GUEST_CART_TTL_MS = 7 * DAY_MS;
export const USER_CART_TTL_MS = 60 * DAY_MS;

export const CART_CURRENCY = 'EGP';

/** Header a guest sends to identify their cart. */
export const CART_TOKEN_HEADER = 'x-cart-token';

export enum CartLineStatus {
  Ok = 'ok',
  InsufficientStock = 'insufficient_stock',
  OutOfStock = 'out_of_stock',
  Unavailable = 'unavailable',
}

/** Codes (not sentences) so the app can show its own translated messages. */
export enum CartNoticeCode {
  PriceChanged = 'PRICE_CHANGED',
  QuantityExceedsStock = 'QUANTITY_EXCEEDS_STOCK',
  OutOfStock = 'OUT_OF_STOCK',
  ItemUnavailable = 'ITEM_UNAVAILABLE',
  QuantityCappedOnMerge = 'QUANTITY_CAPPED_ON_MERGE',
  LinesDroppedOnMerge = 'LINES_DROPPED_ON_MERGE',
}

/** Why something can't go into the cart. Like the notices: codes, not words. */
export enum CartRefusal {
  Unavailable = 'ITEM_UNAVAILABLE',
  OutOfStock = 'OUT_OF_STOCK',
  /** With `available`. */
  NotEnoughStock = 'NOT_ENOUGH_STOCK',
  /** Too many of one item. With `max`, like the next one. */
  LineLimit = 'CART_LINE_LIMIT',
  /** Too many different items. */
  Full = 'CART_FULL',
}
