import { CouponType, type Coupon } from './schemas/coupon.schema';

/**
 * The coupon rules as PURE functions (Phase 10, Step 1): no database, so a
 * unit test can try every case in milliseconds (coupon-rules.spec.ts).
 * CouponsService reads the coupon, then asks these.
 */

/** Why a code can't be used. The app shows a message per reason. */
export type CouponRefusal =
  | 'NOT_FOUND'
  | 'INACTIVE'
  | 'NOT_STARTED'
  | 'EXPIRED'
  | 'USED_UP'
  | 'MIN_SUBTOTAL'
  | 'ALREADY_USED';

/** What the dashboard says about a coupon: does it work now, or why not? */
export enum CouponState {
  Active = 'active',
  Scheduled = 'scheduled',
  Ended = 'ended',
  UsedUp = 'used_up',
  Off = 'off',
}

/**
 * The discount in piasters. Percent: rounded DOWN to a whole piaster, and
 * never above maxDiscount. Never more than the subtotal.
 */
export function couponDiscount(
  coupon: Pick<Coupon, 'type' | 'value' | 'maxDiscount'>,
  subtotal: number,
): number {
  let discount =
    coupon.type === CouponType.Percent
      ? Math.floor((subtotal * coupon.value) / 100)
      : coupon.value;
  if (coupon.type === CouponType.Percent && coupon.maxDiscount != null) {
    discount = Math.min(discount, coupon.maxDiscount);
  }
  return Math.min(discount, subtotal);
}

/** The first reason it doesn't work for anybody, or "active". */
export function couponState(
  coupon: Pick<
    Coupon,
    'isActive' | 'startsAt' | 'endsAt' | 'maxUses' | 'usedCount'
  >,
  now: Date,
): CouponState {
  if (!coupon.isActive) return CouponState.Off;
  if (coupon.startsAt && coupon.startsAt > now) return CouponState.Scheduled;
  if (coupon.endsAt && coupon.endsAt <= now) return CouponState.Ended;
  if (coupon.maxUses != null && coupon.usedCount >= coupon.maxUses) {
    return CouponState.UsedUp;
  }
  return CouponState.Active;
}

const REFUSALS = {
  [CouponState.Off]: 'INACTIVE',
  [CouponState.Scheduled]: 'NOT_STARTED',
  [CouponState.Ended]: 'EXPIRED',
  [CouponState.UsedUp]: 'USED_UP',
} as const;

/**
 * The first rule this coupon breaks right now, or null. The order of the
 * checks is the order the shopper hears about them. ("Already used by
 * you" needs the database: CouponsService checks it after this.)
 */
export function couponRefusal(
  coupon: Pick<
    Coupon,
    'isActive' | 'startsAt' | 'endsAt' | 'maxUses' | 'usedCount' | 'minSubtotal'
  >,
  subtotal: number,
  now: Date,
): Exclude<CouponRefusal, 'NOT_FOUND' | 'ALREADY_USED'> | null {
  const state = couponState(coupon, now);
  if (state !== CouponState.Active) return REFUSALS[state];
  if (subtotal < coupon.minSubtotal) return 'MIN_SUBTOTAL';
  return null;
}
