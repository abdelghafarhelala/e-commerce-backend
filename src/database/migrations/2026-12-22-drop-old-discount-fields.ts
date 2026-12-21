/**
 * Migration (Phase 9, Step 5.3, deploy 3 of 3, "contract"): remove the old
 * discountType / discountValue from products and variants. Their value now
 * lives in `discount: { type, value }`.
 *
 * Run it only when EVERY server runs the contract version: an expand server
 * would write the old fields again (harmless, but this would have to run
 * again).
 *
 * Safety: only documents that HAVE `discount` lose the old fields. A
 * document still without it (the fill migration missed it?) is counted and
 * kept, because removing the fields would lose its discount. Batches of
 * 1,000; a second run changes nothing.
 *
 *   npm run migrate                              # with every other pending migration
 *   npm run migrate:drop-old-discount-fields     # only this one, by hand
 */
import type { Types } from 'mongoose';
import type { Migration } from '../migration-runner';

const BATCH = 1000;
const HAS_OLD = {
  $or: [
    { discountType: { $exists: true } },
    { discountValue: { $exists: true } },
  ],
};

export const migration: Migration = {
  id: '2026-12-22-drop-old-discount-fields',
  description:
    'Remove discountType/discountValue where discount is filled (Phase 9, deploy 3)',
  async up({ db, log }) {
    for (const name of ['products', 'product_variants']) {
      const collection = db.collection<{ _id: Types.ObjectId }>(name);
      let cleaned = 0;
      let lastId: Types.ObjectId | null = null;
      for (;;) {
        const batch = await collection
          .find(
            {
              ...HAS_OLD,
              discount: { $exists: true },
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
          {
            _id: { $in: batch.map((d) => d._id) },
            discount: { $exists: true },
          },
          { $unset: { discountType: '', discountValue: '' } },
        );
        cleaned += result.modifiedCount;
      }
      log(`${name}: ${cleaned} cleaned`);
      const missing = await collection.countDocuments({
        ...HAS_OLD,
        discount: { $exists: false },
      });
      if (missing > 0) {
        log(
          `${name}: ${missing} still without \`discount\`: kept as they are. Run migrate:fill-discount-object, then this again.`,
        );
      }
    }
  },
};
