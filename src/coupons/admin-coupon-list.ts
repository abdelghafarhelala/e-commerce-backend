import { PipelineStage } from 'mongoose';
import { escapeRegex } from '../common/text/search-filter';
import { CouponState } from './coupon-rules';
import { CouponQueryDto } from './dto/coupon-query.dto';

/** The numbers above the dashboard's coupon list. */
export interface CouponTotals {
  total: number;
  /** Work right now. */
  active: number;
  /** Orders that used one. A cancelled order gives its use back. */
  uses: number;
  /** What they took off, in piasters. The same orders as the sales report. */
  discounts: number;
}

/** How many coupons each tab of the dashboard's list would show. */
export interface CouponStateCounts {
  total: number;
  byState: Record<CouponState, number>;
}

/**
 * couponState() for the database, so it can filter and count: the same
 * checks in the same order. A test compares the two. (null is smaller than
 * every date and number, so "no end" needs its own check.)
 */
const stateAt = (now: Date) => ({
  $switch: {
    branches: [
      { case: { $ne: ['$isActive', true] }, then: CouponState.Off },
      { case: { $gt: ['$startsAt', now] }, then: CouponState.Scheduled },
      {
        case: {
          $and: [{ $gt: ['$endsAt', null] }, { $lte: ['$endsAt', now] }],
        },
        then: CouponState.Ended,
      },
      {
        case: {
          $and: [
            { $gt: ['$maxUses', null] },
            { $gte: ['$usedCount', '$maxUses'] },
          ],
        },
        then: CouponState.UsedUp,
      },
    ],
    default: CouponState.Active,
  },
});

/** The list's filters. Each coupon that is left knows its `state`. */
export const couponsMatching = (
  { search, type, state }: CouponQueryDto,
  now = new Date(),
): PipelineStage.FacetPipelineStage[] => [
  {
    $match: {
      ...(type && { type }),
      // Codes are saved in capital letters.
      ...(search && { code: { $regex: escapeRegex(search.toUpperCase()) } }),
    },
  },
  { $addFields: { state: stateAt(now) } },
  ...(state ? [{ $match: { state } }] : []),
];

/** Every state is in the answer, also those without coupons. */
export function toStateCounts(
  groups: { _id: CouponState; count: number }[],
): CouponStateCounts {
  const found = new Map(groups.map(({ _id, count }) => [_id, count]));
  return {
    total: groups.reduce((sum, { count }) => sum + count, 0),
    byState: Object.fromEntries(
      Object.values(CouponState).map((state) => [state, found.get(state) ?? 0]),
    ) as Record<CouponState, number>,
  };
}
