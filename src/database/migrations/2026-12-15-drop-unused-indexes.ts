/**
 * Migration (Phase 6, Step 9): drop the indexes the schemas no longer
 * declare. Mongoose creates missing indexes on start, but never drops old
 * ones, so without this they would stay and keep slowing every save.
 *
 * Only the names below are dropped (never "everything not in the schema"),
 * and a missing one is skipped, so it is safe to run more than once.
 * Before running it on a real database, hide them first and watch for a
 * day (docs/phase-6-performance.md, Step 9):
 *   db.products.hideIndex('status_1')   ...   db.products.unhideIndex(...)
 *
 *   npm run migrate                       # with every other pending migration
 *   npm run migrate:drop-unused-indexes   # only this one, by hand
 */
import type { Migration } from '../migration-runner';

const UNUSED: Record<string, string[]> = {
  products: [
    'status_1',
    'category_1',
    'brand_1',
    'name_1',
    'category_1_brand_1_status_1',
  ],
  product_variants: ['product_1_price_1_stock_1_isActive_1'],
};

export const migration: Migration = {
  id: '2026-12-15-drop-unused-indexes',
  description:
    'Create {category, createdAt, _id}, drop 6 unused indexes (Phase 6)',
  async up({ db, log }) {
    // The replacement must exist BEFORE the old ones go (the admin category
    // filter would sort in memory in between). Creating an existing index
    // does nothing.
    await db
      .collection('products')
      .createIndex({ category: 1, createdAt: -1, _id: -1 });

    for (const [collection, names] of Object.entries(UNUSED)) {
      const existing = new Set(
        (await db.collection(collection).indexes()).map((i) => i.name),
      );
      for (const name of names) {
        if (!existing.has(name)) {
          log(`${collection}.${name}: already gone`);
          continue;
        }
        await db.collection(collection).dropIndex(name);
        log(`${collection}.${name}: dropped`);
      }
    }
  },
};
