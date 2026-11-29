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
 *   npm run migrate:string-refs                          # MONGO_URI from .env
 *   MONGO_URI=mongodb://... npm run migrate:string-refs  # any other database
 */
import 'dotenv/config';
import mongoose from 'mongoose';

const REFS: Record<string, string[]> = {
  products: ['category'],
  product_variants: ['product'],
  inventory_movements: ['variant', 'createdBy'],
  categories: ['parent'],
  sessions: ['user'],
};

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is not set');
  }
  await mongoose.connect(uri);
  const db = mongoose.connection.db!;
  console.log(`Migrating string refs in "${db.databaseName}"...`);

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
      console.log(
        `  ${collection}.${field}: converted ${result.modifiedCount}${warning}`,
      );
    }
  }
  await mongoose.disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
