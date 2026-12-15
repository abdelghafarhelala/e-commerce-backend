import { DiscountType } from './enums/discount-type.enum';
import { computeProductSummary } from './product-summary';

/**
 * Phase 6, Step 5: the summary of a product's variants, saved on the product
 * so the price / stock / discount filters don't need to read variants.
 */
describe('computeProductSummary', () => {
  const noDiscount = { discountType: null, discountValue: null };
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
    });
  });

  it('applies the product discount, and a variant discount wins over it', () => {
    const product = {
      discountType: DiscountType.Percentage,
      discountValue: 10,
    };
    const summary = computeProductSummary(product, [
      variant(10000, 1), // 10% off -> 9000
      variant(20000, 1, {
        discountType: DiscountType.Amount,
        discountValue: 15000,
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
        discountType: DiscountType.Percentage,
        discountValue: 5,
      }),
    ]);
    expect(summary.hasDiscount).toBe(true);
  });

  it('an inactive variant with a discount does not count', () => {
    const summary = computeProductSummary(noDiscount, [
      variant(10000, 1),
      variant(10000, 1, {
        isActive: false,
        discountType: DiscountType.Percentage,
        discountValue: 5,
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
    });
  });
});
