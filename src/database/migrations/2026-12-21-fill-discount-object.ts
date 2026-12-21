/**
 * Migration (Phase 9, Step 5.2, deploy 2 of 3): fill `discount: { type,
 * value }` (or null) on every product and variant saved before the expand
 * deploy, from their old discountType / discountValue.
 *
 * Run it only when EVERY server runs the expand version (deploy 1): from
 * then on, any save writes both shapes, so nothing can undo this work.
 *
 * Batches of 1,000 by _id. Only documents WITHOUT `discount` are touched,
 * so a second run changes nothing. The old fields stay (removed in deploy 3).
 *
 *   npm run migrate                           # with every other pending migration
 *   npm run migrate:fill-discount-object      # only this one, by hand
 */
import type { Types } from 'mongoose';
import type { Migration } from '../migration-runner';

const BATCH = 1000;

/** The new shape, computed by MongoDB from the old fields (a pipeline update). */
const FILL = [
  {
    $set: {
      discount: {
        $cond: [
          {
            $and: [
              { $ne: [{ $ifNull: ['$discountType', null] }, null] },
              { $ne: [{ $ifNull: ['$discountValue', null] }, null] },
            ],
          },
          { type: '$discountType', value: '$discountValue' },
          null,
        ],
      },
    },
  },
];

export const migration: Migration = {
  id: '2026-12-21-fill-discount-object',
  description:
    'Fill discount { type, value } from discountType/discountValue (Phase 9, deploy 2)',
  async up({ db, log }) {
    for (const name of ['products', 'product_variants']) {
      const collection = db.collection<{ _id: Types.ObjectId }>(name);
      let filled = 0;
      let lastId: Types.ObjectId | null = null;
      for (;;) {
        const batch = await collection
          .find(
            {
              discount: { $exists: false },
              ...(lastId ? { _id: { $gt: lastId } } : {}),
            },
            { projection: { _id: 1 } },
          )
          .sort({ _id: 1 })
          .limit(BATCH)
          .toArray();
        if (!batch.length) break;
        lastId = batch[batch.length - 1]._id;
        const result = await collection.updateMany(
          // Still without `discount`: an app save in between already wrote it.
          {
            _id: { $in: batch.map((d) => d._id) },
            discount: { $exists: false },
          },
          FILL,
        );
        filled += result.modifiedCount;
      }
      log(`${name}: ${filled} filled`);
    }
  },
};
