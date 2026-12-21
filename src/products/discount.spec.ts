import {
  discountFields,
  discountForApi,
  discountOf,
  type StoredDiscount,
} from './discount';
import { DiscountType } from './enums/discount-type.enum';

/**
 * Phase 10, Step 6: the stored discount (Phase 9) had no unit test; mutation
 * testing showed 15 changes to this file that no unit test even reached.
 */
const pct = DiscountType.Percentage;

describe('discountOf (reading what is stored)', () => {
  it.each<[StoredDiscount, unknown, string]>([
    [
      { discount: { type: pct, value: 10 } },
      { type: pct, value: 10 },
      'a discount',
    ],
    [{ discount: null }, null, 'none'],
    [{}, null, 'nothing stored'],
    [
      { discount: { type: pct, value: null as unknown as number } },
      null,
      'a type without a value is none',
    ],
    [
      { discount: { type: null as unknown as DiscountType, value: 10 } },
      null,
      'a value without a type is none',
    ],
  ])('%o -> %o (%s)', (doc, expected) => {
    expect(discountOf(doc)).toEqual(expected);
  });
});

describe('discountFields (what to write)', () => {
  it.each<
    [DiscountType | null | undefined, number | null | undefined, unknown]
  >([
    [pct, 10, { discount: { type: pct, value: 10 } }],
    [null, null, { discount: null }],
    [undefined, undefined, { discount: null }],
    [pct, null, { discount: null }], // half a discount is none
    [null, 10, { discount: null }],
  ])('%p, %p -> %o', (type, value, expected) => {
    expect(discountFields(type, value)).toEqual(expected);
  });
});

describe('discountForApi (the API keeps discountType / discountValue)', () => {
  it('turns { discount } into the two API fields, and hides the stored shape', () => {
    const ret: Record<string, unknown> = {
      name: 'Mug',
      discount: { type: pct, value: 10 },
    };
    expect(discountForApi(null, ret)).toEqual({
      name: 'Mug',
      discountType: pct,
      discountValue: 10,
    });
  });

  it('no discount: both fields null', () => {
    expect(discountForApi(null, { name: 'Mug', discount: null })).toEqual({
      name: 'Mug',
      discountType: null,
      discountValue: null,
    });
  });
});
