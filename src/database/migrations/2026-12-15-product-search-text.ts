/**
 * Migration (Phase 6, Step 6): fill Product.searchText (the name in one
 * clean form, see normalizeSearchText) for every existing product.
 *
 * Batches of 1,000 by _id. Only writes products whose searchText is not
 * already right, so it is safe to run more than once.
 *
 *   npm run migrate              # with every other pending migration
 *   npm run migrate:product-search-text    # only this one, by hand
 */
import type { Types } from 'mongoose';
import { normalizeSearchText } from '../../common/text/search-text';
import type { Migration } from '../migration-runner';

const BATCH = 1000;

export const migration: Migration = {
  id: '2026-12-15-product-search-text',
  description: 'Fill searchText, the cleaned name for search (Phase 6)',
  async up({ db, log }) {
    const products = db.collection<{
      _id: Types.ObjectId;
      name: string;
      searchText?: string;
    }>('products');

    let checked = 0;
    let updated = 0;
    let lastId: Types.ObjectId | null = null;
    for (;;) {
      const batch = await products
        .find(lastId ? { _id: { $gt: lastId } } : {}, {
          projection: { name: 1, searchText: 1 },
        })
        .sort({ _id: 1 })
        .limit(BATCH)
        .toArray();
      if (!batch.length) break;
      lastId = batch[batch.length - 1]._id;
      checked += batch.length;

      const writes = batch
        .map((p) => ({ p, value: normalizeSearchText(p.name ?? '') }))
        // undefined (field missing) must be written too.
        .filter(({ p, value }) => p.searchText !== value)
        .map(({ p, value }) => ({
          updateOne: {
            filter: { _id: p._id },
            update: { $set: { searchText: value } },
          },
        }));
      if (writes.length) {
        await products.bulkWrite(writes, { ordered: false });
        updated += writes.length;
      }
    }
    log(`${checked} products checked, ${updated} updated`);
  },
};
