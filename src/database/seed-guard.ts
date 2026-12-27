import type { Db } from 'mongodb';

/** The one document that says: this data is invented. */
export const SEED_MARKS = 'seed_marks';
interface SeedMark {
  _id: string;
  at: Date;
  products: unknown[];
}
const marks = (db: Db) => db.collection<SeedMark>(SEED_MARKS);

/**
 * The seed wipes products, categories and accounts. So it runs only on a
 * database that is empty, or that holds nothing but its own invented data.
 * An order, a product somebody typed in or changed, a customer's account:
 * refused.
 */
export async function assertSeedable(db: Db): Promise<void> {
  const refuse = (why: string) => {
    throw new Error(
      `Refusing to seed "${db.databaseName}": ${why}. The seed would delete ` +
        'products, categories and accounts. Use an empty database.',
    );
  };
  const has = async (name: string, filter: object = {}) =>
    (await db.collection(name).countDocuments(filter, { limit: 1 })) > 0;

  if (await has('orders')) refuse('it has orders');
  const mark = await marks(db).findOne({ _id: 'seed' });
  if (!mark) {
    for (const name of ['products', 'categories', 'users']) {
      if (await has(name)) refuse(`it has ${name} the seed didn't make`);
    }
    return;
  }
  if (await has('products', { _id: { $nin: mark.products } })) {
    refuse("it has products the seed didn't make");
  }
  // The seed's own dates lie in the past: a later one is somebody's work.
  if (await has('products', { updatedAt: { $gt: mark.at } })) {
    refuse('somebody changed its products');
  }
  const invented = { $or: [{ role: 'admin' }, { email: /@example\.com$/ }] };
  if (await has('users', { $nor: [invented] })) {
    refuse("it has accounts the seed didn't make");
  }
}

/** Before anything is wiped or added: a seed that crashed can run again. */
export async function markAsSeeded(db: Db, products: unknown[]): Promise<void> {
  await marks(db).updateOne(
    { _id: 'seed' },
    { $set: { at: new Date(), products } },
    { upsert: true },
  );
}
