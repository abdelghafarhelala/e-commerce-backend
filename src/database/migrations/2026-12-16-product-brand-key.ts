/**
 * Migration (Phase 6 follow-up): fill Product.brandKey (the brand in one
 * clean form, see brandKeyOf) for every existing product, so the brand
 * filter can use the { status, brandKey, createdAt, _id } index.
 *
 * Batches of 1,000 by _id. Only writes products whose brandKey is not
 * already right, so it is safe to run more than once.
 *
 *   npm run migrate:product-brand-key                          # MONGO_URI from .env
 *   MONGO_URI=mongodb://... npm run migrate:product-brand-key  # another database
 */
import 'dotenv/config';
import mongoose, { Types } from 'mongoose';
import { brandKeyOf } from '../../common/text/search-text';

const BATCH = 1000;

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is not set');
  }
  await mongoose.connect(uri);
  const products = mongoose.connection.db!.collection<{
    _id: Types.ObjectId;
    brand?: string | null;
    brandKey?: string | null;
  }>('products');

  const started = Date.now();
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
      .map((p) => ({ p, key: brandKeyOf(p.brand) }))
      // undefined (field missing) must be written too: it becomes null.
      .filter(({ p, key }) => p.brandKey !== key)
      .map(({ p, key }) => ({
        updateOne: {
          filter: { _id: p._id },
          update: { $set: { brandKey: key } },
        },
      }));
    if (writes.length) {
      await products.bulkWrite(writes, { ordered: false });
      updated += writes.length;
    }
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `brandKey: ${checked} products checked, ${updated} updated, in ${seconds}s`,
  );
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
