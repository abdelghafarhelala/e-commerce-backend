import { Types } from 'mongoose';
import { ProductStatus } from '../src/products/enums/product-status.enum';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Phase 6, Step 4: cursor ("bookmark") pagination on the storefront list.
 *
 *   GET /store/products               -> { data, nextCursor, hasMore }
 *   GET /store/products?after=<c>     -> the next products after the bookmark
 *   GET /store/products?page=2        -> the old shape, for old app versions
 */
interface ListBody {
  data: Array<{ slug: string; createdAt: string; _id: string }>;
  nextCursor?: string | null;
  hasMore?: boolean;
  page?: number;
  totalPages?: number;
}

const PUBLISHED = 47; // not a multiple of the page size, on purpose
const LIMIT = 10;

describe('Storefront cursor pagination (e2e)', () => {
  let t: TestContext;
  let categoryId: Types.ObjectId;
  let otherCategoryId: Types.ObjectId;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    const categories = t.getModel<Record<string, unknown>>('Category');
    const [a, b] = await categories.insertMany([
      { name: 'A', slug: 'a' },
      { name: 'B', slug: 'b' },
    ]);
    categoryId = a._id as Types.ObjectId;
    otherCategoryId = b._id as Types.ObjectId;

    // Groups of 5 products share the SAME createdAt: only the _id
    // tie-breaker keeps their order stable. Drafts are mixed in.
    const base = Date.UTC(2026, 0, 1);
    const products = Array.from({ length: PUBLISHED + 6 }, (_, i) => {
      const createdAt = new Date(base + Math.floor(i / 5) * 60_000);
      return {
        _id: new Types.ObjectId(),
        name: `P${i}`,
        slug: `p-${i}`,
        category: i % 2 === 0 ? categoryId : otherCategoryId,
        status: i < PUBLISHED ? ProductStatus.Published : ProductStatus.Draft,
        // The variant summary (Step 5), as ProductSummaryService would save it
        // for the one variant inserted below.
        minPrice: 1000 * (i + 1),
        maxPrice: 1000 * (i + 1),
        inStock: true,
        hasDiscount: false,
        createdAt,
        updatedAt: createdAt,
      };
    });
    await t.getModel<Record<string, unknown>>('Product').insertMany(products);
    // One active variant each; price = 1000 * i, so a price range is easy.
    await t.getModel<Record<string, unknown>>('ProductVariant').insertMany(
      products.map((p, i) => ({
        product: p._id,
        sku: `SKU-${i}`,
        price: 1000 * (i + 1),
        stock: 5,
        isActive: true,
      })),
    );
  });
  afterAll(() => t.close());

  /** Follows nextCursor until hasMore is false; returns every page. */
  async function walk(query: string): Promise<ListBody[]> {
    const pages: ListBody[] = [];
    let after: string | null | undefined;
    for (let guard = 0; guard < 50; guard++) {
      const sep = query ? '&' : '';
      const url =
        `/store/products?${query}${sep}limit=${LIMIT}` +
        (after ? `&after=${encodeURIComponent(after)}` : '');
      const res = await t.http().get(url).expect(200);
      const body = res.body as ListBody;
      pages.push(body);
      if (!body.hasMore) return pages;
      after = body.nextCursor;
    }
    throw new Error('walk did not end');
  }

  /** Newest first; for the same date, the bigger _id first. */
  function isNewestFirst(items: ListBody['data']): boolean {
    for (let i = 1; i < items.length; i++) {
      const prev = items[i - 1];
      const cur = items[i];
      const byDate =
        new Date(prev.createdAt).getTime() - new Date(cur.createdAt).getTime();
      if (byDate < 0) return false;
      if (byDate === 0 && prev._id <= cur._id) return false;
    }
    return true;
  }

  it('the first page answers { data, nextCursor, hasMore } and no page count', async () => {
    const res = await t
      .http()
      .get(`/store/products?limit=${LIMIT}`)
      .expect(200);
    const body = res.body as ListBody;

    expect(body.data).toHaveLength(LIMIT);
    expect(body.hasMore).toBe(true);
    expect(typeof body.nextCursor).toBe('string');
    expect(body.totalPages).toBeUndefined();
  });

  it('walking with cursors shows every published product exactly once, newest first, even with equal dates', async () => {
    const pages = await walk('');
    const items = pages.flatMap((p) => p.data);
    const slugs = items.map((p) => p.slug);

    expect(slugs).toHaveLength(PUBLISHED);
    expect(new Set(slugs).size).toBe(PUBLISHED);
    expect(isNewestFirst(items)).toBe(true);
    // 47 = 10 + 10 + 10 + 10 + 7
    expect(pages.map((p) => p.data.length)).toEqual([10, 10, 10, 10, 7]);
    const last = pages[pages.length - 1];
    expect(last.hasMore).toBe(false);
    expect(last.nextCursor).toBeNull();
  });

  it('a product added while walking does not make any product appear twice', async () => {
    const first = (
      await t.http().get(`/store/products?limit=${LIMIT}`).expect(200)
    ).body as ListBody;

    // A brand new product arrives: with page/skip, everything would shift by one.
    await t.getModel<Record<string, unknown>>('Product').create({
      name: 'New',
      slug: 'brand-new',
      category: categoryId,
      status: ProductStatus.Published,
    });

    const second = (
      await t
        .http()
        .get(
          `/store/products?limit=${LIMIT}&after=${encodeURIComponent(first.nextCursor as string)}`,
        )
        .expect(200)
    ).body as ListBody;

    const firstSlugs = first.data.map((p) => p.slug);
    const secondSlugs = second.data.map((p) => p.slug);
    expect(secondSlugs.filter((s) => firstSlugs.includes(s))).toEqual([]);
    expect(secondSlugs).not.toContain('brand-new');
  });

  it('cursors work together with a category filter', async () => {
    const items = (await walk(`category=${categoryId.toString()}`)).flatMap(
      (p) => p.data,
    );
    // Published products with an even index: 0, 2, ..., 46 => 24 products.
    expect(items).toHaveLength(24);
    expect(new Set(items.map((p) => p.slug)).size).toBe(24);
    expect(isNewestFirst(items)).toBe(true);
  });

  it('cursors work together with a price filter (the variant path)', async () => {
    // Prices 1000 * (i + 1): i = 9..29 are between 10,000 and 30,000 => 21.
    const items = (await walk('minPrice=10000&maxPrice=30000')).flatMap(
      (p) => p.data,
    );
    expect(items).toHaveLength(21);
    expect(new Set(items.map((p) => p.slug)).size).toBe(21);
    expect(isNewestFirst(items)).toBe(true);
  });

  it('a broken or edited cursor is a clear 400 INVALID_CURSOR, not a crash', async () => {
    for (const bad of ['garbage', 'eyJ2IjoxfQ', '%7B%7D']) {
      const res = await t
        .http()
        .get(`/store/products?after=${bad}`)
        .expect(400);
      expect(res.body.code).toBe('INVALID_CURSOR');
    }
  });

  it('old app versions can still use ?page= and get page and totalPages', async () => {
    const res = await t
      .http()
      .get(`/store/products?page=2&limit=${LIMIT}`)
      .expect(200);
    const body = res.body as ListBody;

    expect(body.page).toBe(2);
    expect(body.totalPages).toBe(5);
    expect(body.data).toHaveLength(LIMIT);
  });

  it('page and after together are refused (which one did you mean?)', async () => {
    const first = (
      await t.http().get(`/store/products?limit=${LIMIT}`).expect(200)
    ).body as ListBody;
    const res = await t
      .http()
      .get(
        `/store/products?page=2&after=${encodeURIComponent(first.nextCursor as string)}`,
      )
      .expect(400);
    expect(res.body.code).toBe('INVALID_PAGINATION');
  });
});
