/**
 * Migration (Phase 6, Step 6): fill Product.searchText (the names in one
 * clean form, see productSearchTexts) for every existing product. Running it
 * again today keeps the Arabic names searchable too.
 *
 * Batches of 1,000 by _id. Only writes products whose searchText is not
 * already right, so it is safe to run more than once.
 *
 *   npm run migrate              # with every other pending migration
 *   npm run migrate:product-search-text    # only this one, by hand
 */
import type { Types } from 'mongoose';
import { productSearchTexts } from '../../common/text/search-text';
import type { Migration } from '../migration-runner';

const BATCH = 1000;

export const migration: Migration = {
  id: '2026-12-15-product-search-text',
  description: 'Fill searchText, the cleaned name for search (Phase 6)',
  async up({ db, log }) {
    const products = db.collection<{
      _id: Types.ObjectId;
      name: string;
      nameAr?: string | null;
      searchText?: string;
      searchTextAr?: string | null;
    }>('products');

    let checked = 0;
    let updated = 0;
    let lastId: Types.ObjectId | null = null;
    for (;;) {
      const batch = await products
        .find(lastId ? { _id: { $gt: lastId } } : {}, {
          projection: { name: 1, nameAr: 1, searchText: 1, searchTextAr: 1 },
        })
        .sort({ _id: 1 })
        .limit(BATCH)
        .toArray();
      if (!batch.length) break;
      lastId = batch[batch.length - 1]._id;
      checked += batch.length;

      const writes = batch
        .map((p) => ({ p, texts: productSearchTexts(p.name ?? '', p.nameAr) }))
        // undefined (field missing) must be written too.
        .filter(
          ({ p, texts }) =>
            p.searchText !== texts.searchText ||
            (p.searchTextAr ?? null) !== texts.searchTextAr,
        )
        .map(({ p, texts }) => ({
          updateOne: {
            filter: { _id: p._id },
            update: { $set: texts },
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
