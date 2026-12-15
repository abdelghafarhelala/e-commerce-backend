/**
 * Migration (Phase 6, Step 6): fill Product.searchText (the name in one
 * clean form, see normalizeSearchText) for every existing product.
 *
 * Batches of 1,000 by _id. Only writes products whose searchText is not
 * already right, so it is safe to run more than once.
 *
 *   npm run migrate:product-search-text                          # MONGO_URI from .env
 *   MONGO_URI=mongodb://... npm run migrate:product-search-text  # another database
 */
import 'dotenv/config';
import mongoose, { Types } from 'mongoose';
import { normalizeSearchText } from '../../common/text/search-text';

const BATCH = 1000;

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is not set');
  }
  await mongoose.connect(uri);
  const products = mongoose.connection.db!.collection<{
    _id: Types.ObjectId;
    name: string;
    searchText?: string;
  }>('products');

  const started = Date.now();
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
      .map((p) => ({ p, clean: normalizeSearchText(p.name ?? '') }))
      .filter(({ p, clean }) => p.searchText !== clean)
      .map(({ p, clean }) => ({
        updateOne: {
          filter: { _id: p._id },
          update: { $set: { searchText: clean } },
        },
      }));
    if (writes.length) {
      await products.bulkWrite(writes, { ordered: false });
      updated += writes.length;
    }
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `searchText: ${checked} products checked, ${updated} updated, in ${seconds}s`,
  );
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
