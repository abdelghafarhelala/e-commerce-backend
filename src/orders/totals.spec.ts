import { computeTotals } from './totals';

/**
 * Phase 10, Step 1: the order total as a table. Each row is one case; the
 * edges (exactly at the threshold, one piaster under) matter most.
 * Shipping 50 EGP, free from 1,000 EGP (all amounts in piasters).
 */
describe('computeTotals', () => {
  const rules = { shippingFee: 5000, freeShippingThreshold: 100000 };

  it.each([
    // subtotal, coupon, shipping, total, why
    [10000, 0, 5000, 15000, 'under the threshold: pay shipping'],
    [100000, 0, 0, 100000, 'exactly at the threshold: free'],
    [99999, 0, 5000, 104999, 'one piaster under: pay shipping'],
    [150000, 0, 0, 150000, 'over the threshold: free'],
    [100000, 5000, 5000, 100000, 'the coupon brings it UNDER: shipping again'],
    [
      150000,
      50000,
      0,
      100000,
      'after the coupon, still exactly at the threshold: free',
    ],
    [
      20000,
      20000,
      5000,
      5000,
      'a coupon worth the whole subtotal: only shipping',
    ],
    [0, 0, 5000, 5000, 'empty subtotal (never reaches checkout, but defined)'],
  ])(
    'subtotal %i, coupon %i: shipping %i, total %i (%s)',
    (subtotal, coupon, shipping, total) => {
      expect(computeTotals(subtotal, coupon, rules)).toEqual({
        subtotal,
        couponDiscount: coupon,
        shippingFee: shipping,
        total,
      });
    },
  );

  it('a threshold of 0 means shipping is always free', () => {
    expect(
      computeTotals(1, 0, { shippingFee: 5000, freeShippingThreshold: 0 })
        .shippingFee,
    ).toBe(0);
  });
});
