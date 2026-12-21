/**
 * Migration (Phase 6 follow-up): fill Product.brandKey (the brand in one
 * clean form, see brandKeyOf) for every existing product, so the brand
 * filter can use the { status, brandKey, createdAt, _id } index.
 *
 * Batches of 1,000 by _id. Only writes products whose brandKey is not
 * already right, so it is safe to run more than once.
 *
 *   npm run migrate              # with every other pending migration
 *   npm run migrate:product-brand-key    # only this one, by hand
 */
import type { Types } from 'mongoose';
import { brandKeyOf } from '../../common/text/search-text';
import type { Migration } from '../migration-runner';

const BATCH = 1000;

export const migration: Migration = {
  id: '2026-12-16-product-brand-key',
  description:
    'Fill brandKey, the cleaned brand for the brand filter (Phase 6)',
  async up({ db, log }) {
    const products = db.collection<{
      _id: Types.ObjectId;
      brand?: string | null;
      brandKey?: string | null;
    }>('products');

    let checked = 0;
    let updated = 0;
    let lastId: Types.ObjectId | null = null;
    for (;;) {
      const batch = await products
        .find(lastId ? { _id: { $gt: lastId } } : {}, {
          projection: { brand: 1, brandKey: 1 },
        })
        .sort({ _id: 1 })
        .limit(BATCH)
        .toArray();
      if (!batch.length) break;
      lastId = batch[batch.length - 1]._id;
      checked += batch.length;

      const writes = batch
        .map((p) => ({ p, value: brandKeyOf(p.brand) }))
        // undefined (field missing) must be written too.
        .filter(({ p, value }) => p.brandKey !== value)
        .map(({ p, value }) => ({
          updateOne: {
            filter: { _id: p._id },
            update: { $set: { brandKey: value } },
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
