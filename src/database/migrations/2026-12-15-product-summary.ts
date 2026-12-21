/**
 * Migration (Phase 6, Step 5): fill the variant summary (minPrice, maxPrice,
 * inStock, hasDiscount) on every existing product.
 *
 * It uses the SAME code as the nightly check (ProductSummaryService.checkAll),
 * so the migration and the app can never compute the summary differently.
 * That's why it needs the Nest app (the runner always passes it).
 *
 * Safe to run more than once: products that are already correct are skipped.
 *
 *   npm run migrate                    # with every other pending migration
 *   npm run migrate:product-summary    # only this one, by hand
 */
import type { Migration } from '../migration-runner';
import { ProductSummaryService } from '../../products/product-summary.service';

export const migration: Migration = {
  id: '2026-12-15-product-summary',
  description: 'Fill minPrice, maxPrice, inStock, hasDiscount (Phase 6)',
  async up({ app, log }) {
    if (!app) {
      throw new Error(
        'product-summary needs the Nest app (run it with npm run migrate)',
      );
    }
    const result = await app
      .get(ProductSummaryService)
      // No log line per product: on the first run, every product is "wrong".
      .checkAll({ logDifferences: false });
    log(`${result.checked} checked, ${result.fixed} filled or fixed`);
  },
};
