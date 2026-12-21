import { DiscountType } from './enums/discount-type.enum';
import {
  computeEffectivePrice,
  effectiveDiscountFor,
  resolveDiscount,
  type ResolvedDiscount,
} from './pricing';

/**
 * Phase 10, Step 6: written after mutation testing showed holes. Stryker
 * removed the "no discount -> full price" check and no test noticed, because
 * none tried a HALF-filled discount (a type without a value, or the reverse).
 */
const pct = DiscountType.Percentage;
const amt = DiscountType.Amount;

describe('computeEffectivePrice', () => {
  it.each<[number, ResolvedDiscount, number, string]>([
    [10000, { discountType: null, discountValue: null }, 10000, 'no discount'],
    [
      10000,
      { discountType: null, discountValue: 10 },
      10000,
      'a value without a type is NO discount',
    ],
    [
      10000,
      { discountType: pct, discountValue: null },
      10000,
      'a type without a value is NO discount',
    ],
    [
      15050,
      { discountType: pct, discountValue: 15 },
      12793,
      '15 %: the cut 2257.5 is floored',
    ],
    [10000, { discountType: pct, discountValue: 100 }, 0, '100 %'],
    [10000, { discountType: amt, discountValue: 2500 }, 7500, 'an amount'],
    [10000, { discountType: amt, discountValue: 10000 }, 0, 'the whole price'],
    [
      10000,
      { discountType: amt, discountValue: 15000 },
      0,
      'more than the price: 0, never negative',
    ],
  ])('%i with %o = %i (%s)', (price, discount, expected) => {
    expect(computeEffectivePrice(price, discount)).toBe(expected);
  });
});

describe('effectiveDiscountFor', () => {
  const product = { discount: { type: pct, value: 10 } };

  it.each<[object, ResolvedDiscount, string]>([
    [
      { discount: { type: amt, value: 500 } },
      { discountType: amt, discountValue: 500 },
      "the variant's own discount wins",
    ],
    [
      { discount: null },
      { discountType: pct, discountValue: 10 },
      "no own discount: the product's",
    ],
    [
      {},
      { discountType: pct, discountValue: 10 },
      "nothing stored: the product's",
    ],
  ])('%o -> %o (%s)', (variant, expected) => {
    expect(effectiveDiscountFor(variant, product)).toEqual(expected);
  });

  it('neither has one: no discount', () => {
    expect(
      effectiveDiscountFor({ discount: null }, { discount: null }),
    ).toEqual({
      discountType: null,
      discountValue: null,
    });
  });

  it('resolveDiscount gives the API shape', () => {
    expect(resolveDiscount({ discount: { type: amt, value: 700 } })).toEqual({
      discountType: amt,
      discountValue: 700,
    });
  });
});
