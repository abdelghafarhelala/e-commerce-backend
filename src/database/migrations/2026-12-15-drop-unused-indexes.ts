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
 *   npm run migrate:drop-unused-indexes                          # MONGO_URI from .env
 *   MONGO_URI=mongodb://... npm run migrate:drop-unused-indexes  # another database
 */
import 'dotenv/config';
import mongoose from 'mongoose';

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

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is not set');
  }
  await mongoose.connect(uri);
  const db = mongoose.connection.db!;

  // The replacement must exist BEFORE the old ones go (the admin category
  // filter would sort in memory in between). The app creates it on start
  // too; creating an existing index does nothing.
  await db
    .collection('products')
    .createIndex({ category: 1, createdAt: -1, _id: -1 });

  for (const [collection, names] of Object.entries(UNUSED)) {
    const existing = new Set(
      (await db.collection(collection).indexes()).map((i) => i.name),
    );
    for (const name of names) {
      if (!existing.has(name)) {
        console.log(`${collection}.${name}: already gone`);
        continue;
      }
      await db.collection(collection).dropIndex(name);
      console.log(`${collection}.${name}: dropped`);
    }
  }
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
