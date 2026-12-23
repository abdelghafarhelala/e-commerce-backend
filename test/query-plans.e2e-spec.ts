import { getConnectionToken } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { normalizeSearchText } from '../src/common/text/search-text';
import { ProductStatus } from '../src/products/enums/product-status.enum';
import { captureQueries, onlyFind } from './utils/query-plans';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Phase 6, Step 2: tests that catch a missing index.
 *
 * An index can disappear by accident (a deleted schema line, a changed
 * query). The app still WORKS, it just gets slow, and no normal test
 * notices. These tests look at HOW MongoDB answered the real request:
 *   - no full scan (COLLSCAN),
 *   - no sorting in memory (the SORT stage),
 *   - documents read close to documents returned.
 *
 * MongoDB may pick a full scan when a collection is tiny (reading 5
 * documents is fast anyway), so we insert a few hundred products first.
 */
const PRODUCTS = 600;
const PAGE = 20;

describe('Query plans (e2e)', () => {
  let t: TestContext;
  let categoryIds: Types.ObjectId[];
  let aSlug: string;

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();

    const products = t.getModel<Record<string, unknown>>('Product');
    const categories = t.getModel<Record<string, unknown>>('Category');
    // Make the test database's indexes match the schema exactly: create the
    // missing ones and drop leftovers from older code. Otherwise a test could
    // pass thanks to an index that the code no longer declares.
    await (products as Model<unknown>).syncIndexes();

    const created = await categories.insertMany(
      ['Phones', 'Laptops', 'Shoes'].map((name) => ({
        name,
        slug: name.toLowerCase(),
      })),
    );
    categoryIds = created.map((c) => c._id as Types.ObjectId);

    // Spread over time and categories, mostly published: like the real shop.
    const now = Date.now();
    const docs = Array.from({ length: PRODUCTS }, (_, i) => {
      const createdAt = new Date(now - i * 60_000);
      // Every 25th product is a mug, for the search tests.
      const name = i % 25 === 0 ? `Blue Mug ${i}` : `Product ${i}`;
      return {
        name,
        searchText: normalizeSearchText(name),
        slug: `product-${i}`,
        category: categoryIds[i % categoryIds.length],
        brand: `Brand ${i % 7}`,
        brandKey: `brand ${i % 7}`,
        status:
          i % 10 === 0
            ? ProductStatus.Draft
            : i % 10 === 1
              ? ProductStatus.Archived
              : ProductStatus.Published,
        // Variant summary (Step 5): "from" prices 10.00 to 500.00 EGP.
        minPrice: 1000 * ((i % 50) + 1),
        maxPrice: 1000 * ((i % 50) + 1),
        inStock: i % 3 !== 0,
        hasDiscount: i % 4 === 0,
        // 12 products, all published, have the smallest size.
        choices: [
          {
            sizeKey: i % 50 === 3 ? '0-3m' : '2-3y',
            colorKey: 'blue',
            inStock: i % 3 !== 0,
          },
        ],
        createdAt,
        updatedAt: createdAt,
      };
    });
    await products.insertMany(docs);
    aSlug = 'product-5';
  });
  afterAll(() => t.close());

  const connection = () => t.app.get<Connection>(getConnectionToken());

  it('the product list (newest first) uses an index, does not sort in memory, and reads about 20 products', async () => {
    const queries = await captureQueries(connection(), () =>
      t.http().get(`/store/products?limit=${PAGE}`).expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.plan).not.toContain('COLLSCAN');
    expect(main.sortInMemory).toBe(false);
    // PAGE + 1: one extra product only tells us "there is more".
    expect(main.returned).toBe(PAGE + 1);
    // Some slack (2x) for drafts the index can't skip in other shapes,
    // but nowhere near "all published products" (480 here).
    expect(main.docsRead).toBeLessThanOrEqual(PAGE * 2);
  });

  it('the category page (newest first) uses an index, does not sort in memory, and reads about 20 products', async () => {
    const queries = await captureQueries(connection(), () =>
      t
        .http()
        .get(
          `/store/products?limit=${PAGE}&category=${categoryIds[1].toString()}`,
        )
        .expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.plan).not.toContain('COLLSCAN');
    expect(main.sortInMemory).toBe(false);
    // PAGE + 1: one extra product only tells us "there is more".
    expect(main.returned).toBe(PAGE + 1);
    expect(main.docsRead).toBeLessThanOrEqual(PAGE * 2);
  });

  it('the storefront list no longer counts every product (no count question)', async () => {
    const queries = await captureQueries(connection(), () =>
      t.http().get(`/store/products?limit=${PAGE}`).expect(200),
    );
    const productQueries = queries.filter((q) => q.collection === 'products');
    expect(productQueries.map((q) => q.kind)).toEqual(['find']);
  });

  it('a far page with a cursor reads about 20 index entries, not everything before it', async () => {
    // Walk to the 20th page (400 products in) by following nextCursor.
    let after = '';
    for (let page = 0; page < 20; page++) {
      const res = await t
        .http()
        .get(`/store/products?limit=${PAGE}${after ? `&after=${after}` : ''}`)
        .expect(200);
      after = encodeURIComponent(res.body.nextCursor as string);
    }

    const queries = await captureQueries(connection(), () =>
      t.http().get(`/store/products?limit=${PAGE}&after=${after}`).expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.sortInMemory).toBe(false);
    // With skip, this would be about 420 keys. With the bookmark, MongoDB
    // jumps straight to it.
    expect(main.keysRead).toBeLessThanOrEqual((PAGE + 1) * 2);
    expect(main.docsRead).toBeLessThanOrEqual((PAGE + 1) * 2);
  });

  it('the price + stock filter reads products only: one find, no $lookup, no sort in memory', async () => {
    const queries = await captureQueries(connection(), () =>
      t
        .http()
        .get(
          `/store/products?limit=${PAGE}&minPrice=10000&maxPrice=30000&inStock=true`,
        )
        .expect(200),
    );
    const productQueries = queries.filter((q) => q.collection === 'products');
    // Before Step 5: one aggregate that joined every product with its variants.
    expect(productQueries.map((q) => q.kind)).toEqual(['find']);
    const main = productQueries[0];
    expect(main.plan).not.toContain('COLLSCAN');
    expect(main.sortInMemory).toBe(false);
    expect(main.returned).toBe(PAGE + 1);
  });

  it('search uses the text index, not a scan of every product', async () => {
    const queries = await captureQueries(connection(), () =>
      t.http().get(`/store/products?limit=${PAGE}&search=mug`).expect(200),
    );
    const main = onlyFind(queries, 'products');
    expect(main.plan).not.toContain('COLLSCAN');
    // The text index's internal keys are called _fts / _ftsx.
    expect(main.plan).toContain('_fts');
    // 24 products are mugs. The text plan loads each match twice (once to
    // check the words, once more for the status filter), so 48, not 600.
    expect(main.docsRead).toBeLessThanOrEqual(24 * 2);
  });

  it('suggestions jump to the prefix in the { status, searchText } index, already in order', async () => {
    const queries = await captureQueries(connection(), () =>
      t.http().get('/store/products/suggest?q=product 1').expect(200),
    );
    const main = onlyFind(queries, 'products');
    expect(main.plan).toContain('IXSCAN { status: 1, searchText: 1 }');
    expect(main.sortInMemory).toBe(false);
    expect(main.returned).toBe(10);
    expect(main.docsRead).toBeLessThanOrEqual(10);
  });

  it('the admin product list (all statuses, newest first) uses an index, does not sort in memory, and reads about 20 products', async () => {
    // No status filter: the admin sees drafts and archived products too, so
    // the storefront indexes (which start with status) can't help here.
    const token = await t.loginAsAdmin();
    const queries = await captureQueries(connection(), () =>
      t
        .http()
        .get(`/products?limit=${PAGE}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.plan).not.toContain('COLLSCAN');
    expect(main.sortInMemory).toBe(false);
    expect(main.returned).toBe(PAGE);
    expect(main.docsRead).toBeLessThanOrEqual(PAGE * 2);
  });

  it('the admin list filtered by category uses an index, does not sort in memory, and reads about 20 products', async () => {
    const token = await t.loginAsAdmin();
    const queries = await captureQueries(connection(), () =>
      t
        .http()
        .get(`/products?limit=${PAGE}&category=${categoryIds[1].toString()}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.plan).not.toContain('COLLSCAN');
    expect(main.sortInMemory).toBe(false);
    expect(main.returned).toBe(PAGE);
    expect(main.docsRead).toBeLessThanOrEqual(PAGE * 2);
  });

  it('the brand filter uses an index, does not sort in memory, and reads about 20 products', async () => {
    const queries = await captureQueries(connection(), () =>
      t.http().get(`/store/products?limit=${PAGE}&brand=brand%203`).expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.plan).not.toContain('COLLSCAN');
    expect(main.sortInMemory).toBe(false);
    expect(main.returned).toBe(PAGE + 1);
    expect(main.docsRead).toBeLessThanOrEqual((PAGE + 1) * 2);
  });

  it('a brand nobody has reads nothing (it used to read every product)', async () => {
    const queries = await captureQueries(connection(), () =>
      t.http().get(`/store/products?limit=${PAGE}&brand=nobody`).expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.docsRead).toBe(0);
    expect(main.keysRead).toBeLessThanOrEqual(1);
  });

  it('a size that few products have reads only those products', async () => {
    const queries = await captureQueries(connection(), () =>
      t.http().get(`/store/products?limit=${PAGE}&size=0-3m`).expect(200),
    );
    const main = onlyFind(queries, 'products');

    // Without its index: every published product (480), to find 12.
    expect(main.returned).toBe(12);
    expect(main.docsRead).toBeLessThanOrEqual(12);
    expect(main.sortInMemory).toBe(false);
  });

  it('two sizes are two sorted runs, merged: no sort in memory', async () => {
    const queries = await captureQueries(connection(), () =>
      t.http().get(`/store/products?limit=${PAGE}&size=0-3m,2-3y`).expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.plan).not.toContain('COLLSCAN');
    expect(main.sortInMemory).toBe(false);
    expect(main.docsRead).toBeLessThanOrEqual((PAGE + 1) * 2);
  });

  it.each(['price_asc', 'price_desc'])(
    '%s: page 1 and a later page read about 20 products, already in order',
    async (sort) => {
      const url = `/store/products?limit=${PAGE}&sort=${sort}`;
      let after = '';
      for (let page = 1; page <= 3; page++) {
        let next = '';
        const queries = await captureQueries(connection(), async () => {
          const { body } = await t.http().get(`${url}${after}`).expect(200);
          next = body.nextCursor as string;
        });
        const main = onlyFind(queries, 'products');
        expect(main.plan).not.toContain('COLLSCAN');
        expect(main.sortInMemory).toBe(false);
        expect(main.returned).toBe(PAGE + 1);
        // Slack for the bookmark's own price: up to 10 products share one.
        expect(main.docsRead).toBeLessThanOrEqual(PAGE * 2);
        after = `&after=${encodeURIComponent(next)}`;
      }
    },
  );

  it('the admin brand filter (all statuses) does not sort in memory either', async () => {
    const token = await t.loginAsAdmin();
    const queries = await captureQueries(connection(), () =>
      t
        .http()
        .get(`/products?limit=${PAGE}&brand=brand%203`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.plan).not.toContain('COLLSCAN');
    expect(main.sortInMemory).toBe(false);
    expect(main.returned).toBe(PAGE);
    // One sorted run per status (published, draft, archived), merged.
    expect(main.docsRead).toBeLessThanOrEqual(PAGE * 3);
  });

  /**
   * Step 9: every index costs time on every save. These are the indexes the
   * schemas declare, each one used by a query above (or unique, to keep data
   * correct). Adding one should be a decision, not an accident: update this
   * list together with the query it serves.
   */
  it('products and variants declare exactly the indexes we use', () => {
    const declared = (name: string) =>
      t
        .getModel<Record<string, unknown>>(name)
        .schema.indexes()
        .map(([keys]) => JSON.stringify(keys))
        .sort();

    expect(declared('Product')).toEqual(
      [
        { slug: 1 }, // product page; unique
        { status: 1, category: 1, createdAt: -1, _id: -1 }, // category page
        { status: 1, createdAt: -1, _id: -1 }, // list, price, published count
        { createdAt: -1, _id: -1 }, // admin list
        { category: 1, createdAt: -1, _id: -1 }, // admin list by category
        { searchText: 'text' }, // search
        { status: 1, searchText: 1 }, // suggestions
        { status: 1, searchTextAr: 1 }, // suggestions typed in Arabic
        { status: 1, brandKey: 1, createdAt: -1, _id: -1 }, // brand filter
        // size and age filters (website, Step 2)
        { status: 1, 'choices.sizeKey': 1, createdAt: -1, _id: -1 },
        // cheapest and most expensive first (website)
        { status: 1, minPrice: 1, _id: -1 },
        { imageIds: 1 }, // "is this upload still used?" (Phase 7 cleanup)
      ]
        .map((k) => JSON.stringify(k))
        .sort(),
    );
    expect(declared('ProductVariant')).toEqual(
      [
        { product: 1 }, // a product's variants ($in, $lookup)
        { sku: 1 }, // unique
        { imageIds: 1 }, // "is this upload still used?" (Phase 7 cleanup)
      ]
        .map((k) => JSON.stringify(k))
        .sort(),
    );
  });

  it('the product page finds its product with one index lookup (guard: passes today, must keep passing)', async () => {
    const queries = await captureQueries(connection(), () =>
      t.http().get(`/store/products/${aSlug}`).expect(200),
    );
    const main = onlyFind(queries, 'products');

    expect(main.plan).toContain('IXSCAN');
    expect(main.docsRead).toBe(1);
  });
});
