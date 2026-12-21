import fc from 'fast-check';
import { couponDiscount } from '../coupons/coupon-rules';
import { CouponType } from '../coupons/schemas/coupon.schema';
import { computeTotals } from '../orders/totals';
import { DiscountType } from '../products/enums/discount-type.enum';
import { computeEffectivePrice } from '../products/pricing';

/**
 * Phase 10, Step 1 (decision 3): property-based tests for the money rules.
 * Instead of a few hand-picked rows, fast-check tries hundreds of random
 * inputs and checks rules that must ALWAYS hold. When one breaks, it
 * shrinks the input to the smallest example that still breaks it.
 *
 * Amounts: integers in piasters, up to 10 million EGP.
 */
const money = fc.integer({ min: 0, max: 1_000_000_000 });
const percent = fc.integer({ min: 1, max: 100 });

describe('money rules always hold', () => {
  it('a discounted price is a whole number between 0 and the price', async () => {
    await fc.assert(
      fc.property(
        money,
        fc.oneof(
          percent.map((value) => ({
            discountType: DiscountType.Percentage,
            discountValue: value,
          })),
          money.map((value) => ({
            discountType: DiscountType.Amount,
            discountValue: value,
          })),
          fc.constant({ discountType: null, discountValue: null }),
        ),
        (price, discount) => {
          const paid = computeEffectivePrice(price, discount);
          return Number.isInteger(paid) && paid >= 0 && paid <= price;
        },
      ),
    );
  });

  it('a bigger percentage never makes the price higher', async () => {
    await fc.assert(
      fc.property(money, percent, percent, (price, a, b) => {
        const [low, high] = a <= b ? [a, b] : [b, a];
        const at = (value: number) =>
          computeEffectivePrice(price, {
            discountType: DiscountType.Percentage,
            discountValue: value,
          });
        return at(high) <= at(low);
      }),
    );
  });

  it('a coupon takes off a whole number, never more than the subtotal or the cap', async () => {
    await fc.assert(
      fc.property(
        money,
        fc.record({
          type: fc.constantFrom(CouponType.Percent, CouponType.Fixed),
          value: fc.integer({ min: 1, max: 1_000_000 }),
          maxDiscount: fc.option(money, { nil: null }),
        }),
        (subtotal, coupon) => {
          const off = couponDiscount(
            {
              ...coupon,
              value:
                coupon.type === CouponType.Percent
                  ? Math.min(coupon.value, 100)
                  : coupon.value,
            },
            subtotal,
          );
          const capped =
            coupon.type !== CouponType.Percent ||
            coupon.maxDiscount == null ||
            off <= coupon.maxDiscount;
          return Number.isInteger(off) && off >= 0 && off <= subtotal && capped;
        },
      ),
    );
  });

  it('the total is a whole number, never negative, and shipping is either 0 or the fee', async () => {
    await fc.assert(
      fc.property(
        money,
        money,
        money,
        money,
        (subtotal, rawCoupon, fee, threshold) => {
          const coupon = Math.min(rawCoupon, subtotal); // a coupon never exceeds the subtotal
          const t = computeTotals(subtotal, coupon, {
            shippingFee: fee,
            freeShippingThreshold: threshold,
          });
          return (
            Number.isInteger(t.total) &&
            t.total >= 0 &&
            (t.shippingFee === 0 || t.shippingFee === fee) &&
            t.total === subtotal - coupon + t.shippingFee
          );
        },
      ),
    );
  });

  it('more coupon discount never makes the total higher, except by bringing shipping back', async () => {
    const rules = { shippingFee: 5000, freeShippingThreshold: 100000 };
    await fc.assert(
      fc.property(money, money, money, (subtotal, a, b) => {
        const [small, big] = [
          Math.min(a, b, subtotal),
          Math.min(Math.max(a, b), subtotal),
        ];
        const before = computeTotals(subtotal, small, rules);
        const after = computeTotals(subtotal, big, rules);
        // The total can only go UP by the shipping fee coming back.
        return after.total <= before.total + rules.shippingFee;
      }),
    );
  });
});
