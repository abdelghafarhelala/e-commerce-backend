import { couponDiscount, couponRefusal } from './coupon-rules';
import { CouponType } from './schemas/coupon.schema';

/**
 * Phase 10, Step 1: the coupon rules as tables. They used to be tested only
 * through HTTP; now each rule is one row, and a failing row names the rule.
 */
const base = {
  // A plain table of numbers would widen null; the types below keep it honest.
  type: CouponType.Percent,
  value: 10,
  minSubtotal: 0,
  maxDiscount: null as number | null,
  maxUses: null as number | null,
  usedCount: 0,
  isActive: true,
  startsAt: null as Date | null,
  endsAt: null as Date | null,
};

describe('couponDiscount', () => {
  it.each<[CouponType, number, number | null, number, number, string]>([
    // type, value, maxDiscount, subtotal, expected, why
    [CouponType.Percent, 10, null, 15050, 1505, '10 % of 150.50 EGP'],
    [
      CouponType.Percent,
      15,
      null,
      15050,
      2257,
      'rounded DOWN to a whole piaster (2257.5)',
    ],
    [CouponType.Percent, 50, 10000, 30000, 10000, 'capped by maxDiscount'],
    [CouponType.Percent, 50, 10000, 18000, 9000, 'under the cap: not capped'],
    [CouponType.Percent, 100, null, 12345, 12345, '100 %: the whole subtotal'],
    [CouponType.Fixed, 5000, null, 20000, 5000, 'fixed 50 EGP'],
    [
      CouponType.Fixed,
      5000,
      null,
      3000,
      3000,
      'fixed, more than the subtotal: never above it',
    ],
    [
      CouponType.Fixed,
      5000,
      1000,
      20000,
      5000,
      'maxDiscount is for percent coupons only',
    ],
    [CouponType.Percent, 10, null, 0, 0, 'empty subtotal: nothing off'],
  ])(
    '%s %i (cap %p) on %i = %i (%s)',
    (type, value, maxDiscount, subtotal, expected) => {
      expect(couponDiscount({ type, value, maxDiscount }, subtotal)).toBe(
        expected,
      );
    },
  );
});

describe('couponRefusal', () => {
  const now = new Date('2026-12-22T12:00:00Z');
  const before = new Date('2026-12-22T11:59:59Z');
  const after = new Date('2026-12-22T12:00:01Z');

  it.each<[Partial<typeof base>, number, string | null]>([
    // what changes, subtotal, expected reason
    [{}, 1000, null],
    [{ isActive: false }, 1000, 'INACTIVE'],
    [{ startsAt: after }, 1000, 'NOT_STARTED'],
    [{ startsAt: now }, 1000, null], // starts this very moment: works
    [{ endsAt: now }, 1000, 'EXPIRED'], // ends this very moment: over
    [{ endsAt: after }, 1000, null],
    [{ endsAt: before }, 1000, 'EXPIRED'],
    [{ maxUses: 5, usedCount: 5 }, 1000, 'USED_UP'],
    [{ maxUses: 5, usedCount: 4 }, 1000, null], // the last use is still free
    [{ minSubtotal: 20000 }, 19999, 'MIN_SUBTOTAL'],
    [{ minSubtotal: 20000 }, 20000, null], // exactly the minimum: works
    // Several problems: the first in this order wins (what the shopper sees).
    [{ isActive: false, endsAt: before }, 1000, 'INACTIVE'],
    [{ endsAt: before, maxUses: 1, usedCount: 1 }, 1000, 'EXPIRED'],
  ])('%o, subtotal %i: %p', (change, subtotal, expected) => {
    expect(couponRefusal({ ...base, ...change }, subtotal, now)).toBe(expected);
  });
});
