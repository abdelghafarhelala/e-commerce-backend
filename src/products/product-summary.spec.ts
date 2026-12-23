import { DiscountType } from './enums/discount-type.enum';
import { computeProductSummary, sameSummary } from './product-summary';

/**
 * Phase 6, Step 5: the summary of a product's variants, saved on the product
 * so the price / stock / discount filters don't need to read variants.
 */
describe('computeProductSummary', () => {
  const noDiscount = { discount: null };
  const variant = (
    price: number,
    stock: number,
    extra: Record<string, unknown> = {},
  ) => ({ price, stock, isActive: true, ...noDiscount, ...extra });

  it('min and max are the prices the shopper pays, over active variants only', () => {
    expect(
      computeProductSummary(noDiscount, [
        variant(30000, 1),
        variant(10000, 1),
        variant(5000, 1, { isActive: false }), // ignored
        variant(20000, 1),
      ]),
    ).toEqual({
      minPrice: 10000,
      maxPrice: 30000,
      inStock: true,
      hasDiscount: false,
      choices: [],
    });
  });

  it('applies the product discount, and a variant discount wins over it', () => {
    const product = {
      discount: { type: DiscountType.Percentage, value: 10 },
    };
    const summary = computeProductSummary(product, [
      variant(10000, 1), // 10% off -> 9000
      variant(20000, 1, {
        discount: { type: DiscountType.Amount, value: 15000 },
      }), // own discount -> 5000
    ]);
    expect(summary.minPrice).toBe(5000);
    expect(summary.maxPrice).toBe(9000);
    expect(summary.hasDiscount).toBe(true);
  });

  it('hasDiscount is true when only one active variant has its own discount', () => {
    const summary = computeProductSummary(noDiscount, [
      variant(10000, 1),
      variant(10000, 1, {
        discount: { type: DiscountType.Percentage, value: 5 },
      }),
    ]);
    expect(summary.hasDiscount).toBe(true);
  });

  it('an inactive variant with a discount does not count', () => {
    const summary = computeProductSummary(noDiscount, [
      variant(10000, 1),
      variant(10000, 1, {
        isActive: false,
        discount: { type: DiscountType.Percentage, value: 5 },
      }),
    ]);
    expect(summary.hasDiscount).toBe(false);
  });

  it('inStock: at least one ACTIVE variant has stock', () => {
    expect(
      computeProductSummary(noDiscount, [
        variant(10000, 0),
        variant(10000, 4, { isActive: false }),
      ]).inStock,
    ).toBe(false);
    expect(
      computeProductSummary(noDiscount, [variant(10000, 0), variant(10000, 1)])
        .inStock,
    ).toBe(true);
  });

  it('no active variant: no price, not in stock', () => {
    expect(
      computeProductSummary(noDiscount, [
        variant(10000, 3, { isActive: false }),
      ]),
    ).toEqual({
      minPrice: null,
      maxPrice: null,
      inStock: false,
      hasDiscount: false,
      choices: [],
    });
  });

  describe('choices: the sizes and colors a shopper can pick', () => {
    const pick = (
      sizeKey: string | null,
      colorKey: string | null,
      stock: number,
      extra: Record<string, unknown> = {},
    ) => variant(100, stock, { sizeKey, colorKey, ...extra });
    const choicesOf = (...variants: ReturnType<typeof pick>[]) =>
      computeProductSummary(noDiscount, variants).choices;

    it('one per active variant, each with its own stock', () => {
      expect(
        choicesOf(
          pick('6-9m', 'blue', 0),
          pick('3-6m', 'blue', 2),
          pick('3-6m', 'pink', 5, { isActive: false }),
        ),
      ).toEqual([
        { sizeKey: '3-6m', colorKey: 'blue', inStock: true },
        { sizeKey: '6-9m', colorKey: 'blue', inStock: false },
      ]);
    });

    it('two variants with the same size and color (cotton, wool) are one choice', () => {
      expect(
        choicesOf(pick('3-6m', 'blue', 0), pick('3-6m', 'blue', 1)),
      ).toEqual([{ sizeKey: '3-6m', colorKey: 'blue', inStock: true }]);
    });

    it('nothing picked from a list: no choice. Only one of the two: null', () => {
      expect(choicesOf(pick(null, null, 3), pick(null, 'red', 1))).toEqual([
        { sizeKey: null, colorKey: 'red', inStock: true },
      ]);
      expect(choicesOf(variant(100, 1))).toEqual([]);
    });
  });

  describe('sameSummary', () => {
    const summary = computeProductSummary(noDiscount, [
      variant(100, 1, { sizeKey: '3-6m' }),
      variant(100, 1, { sizeKey: '6-9m' }),
    ]);

    it('sees a missing, a different and an equal list of choices', () => {
      expect(sameSummary(summary, structuredClone(summary))).toBe(true);
      expect(sameSummary({ ...summary, choices: undefined }, summary)).toBe(
        false,
      );
      const [first, second] = summary.choices;
      expect(
        sameSummary(
          { ...summary, choices: [first, { ...second, inStock: false }] },
          summary,
        ),
      ).toBe(false);
    });

    it('a product made before the field, with nothing to pick, is not wrong', () => {
      const none = computeProductSummary(noDiscount, [variant(100, 1)]);
      expect(sameSummary({ ...none, choices: undefined }, none)).toBe(true);
    });
  });
});
