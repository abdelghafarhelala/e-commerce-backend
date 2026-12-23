/**
 * Migration (the website, Step 2): fill `choices` on every product: the sizes
 * and colors that can be picked, and which of them are in stock. The website's
 * filters read it, so a product without it is never found by size or color.
 *
 * The same code as the nightly check (ProductSummaryService.checkAll), like
 * the first summary migration. Runs after fill-variant-size-and-color, which
 * gives the variants the keys that are copied here.
 *
 * Safe while the old version still serves: it only adds a field that the old
 * version never reads. A size that the OLD version sells out after this ran
 * keeps an old copy until the nightly check (03:30), or until this runs again.
 *
 * Safe to run more than once: products that are already correct are skipped.
 *
 *   npm run migrate                    # with every other pending migration
 *   npm run migrate:product-choices    # only this one, by hand
 */
import type { Migration } from '../migration-runner';
import { ProductSummaryService } from '../../products/product-summary.service';

export const migration: Migration = {
  id: '2026-12-23-product-choices',
  description: 'Fill choices (size, color, in stock) on products (website)',
  async up({ app, log }) {
    if (!app) {
      throw new Error(
        'product-choices needs the Nest app (run it with npm run migrate)',
      );
    }
    const result = await app
      .get(ProductSummaryService)
      // No log line per product: on the first run, every product is "wrong".
      .checkAll({ logDifferences: false });
    log(`${result.checked} checked, ${result.fixed} filled or fixed`);
  },
};
