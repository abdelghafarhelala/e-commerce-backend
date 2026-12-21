/**
 * Migration: convert reference fields that were stored as STRINGS into real
 * ObjectIds.
 *
 * Why: until Phase 1 the schemas used `type: Types.ObjectId`, which
 * @nestjs/mongoose v12 turns into a `Mixed` path. Ids sent by the API as
 * strings (e.g. product.category) were saved as strings, and queries by id
 * silently matched nothing.
 *
 * Safe to run more than once (idempotent): it only converts string values
 * that are valid 24-hex ObjectIds, and does nothing when none are left.
 *
 *   npm run migrate                      # with every other pending migration
 *   npm run migrate:string-refs          # only this one, by hand
 */
import type { Migration } from '../migration-runner';

const REFS: Record<string, string[]> = {
  products: ['category'],
  product_variants: ['product'],
  inventory_movements: ['variant', 'createdBy'],
  categories: ['parent'],
  sessions: ['user'],
};

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

export const migration: Migration = {
  id: '2026-11-29-string-refs-to-objectid',
  description: 'Turn string references into real ObjectIds (Phase 1)',
  async up({ db, log }) {
    for (const [collection, fields] of Object.entries(REFS)) {
      for (const field of fields) {
        // Pipeline update: $toObjectId converts inside MongoDB, in one pass.
        const result = await db
          .collection(collection)
          .updateMany({ [field]: { $type: 'string', $regex: OBJECT_ID_HEX } }, [
            { $set: { [field]: { $toObjectId: '$' + field } } },
          ]);
        const leftover = await db
          .collection(collection)
          .countDocuments({ [field]: { $type: 'string' } });
        const warning = leftover
          ? `  ⚠️ ${leftover} non-ObjectId strings left, check manually`
          : '';
        log(
          `${collection}.${field}: converted ${result.modifiedCount}${warning}`,
        );
      }
    }
  },
};
