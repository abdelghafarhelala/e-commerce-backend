import { type FilterProduct, filterShop } from './utils/filter-shop';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * The website, before Step 4: "cheapest first" and "most expensive first".
 * The price is the "from" price on the card, as in the price filter.
 */
describe('Storefront sorting (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof filterShop>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = filterShop(t);
    await shop.lists();
  });
  afterAll(() => t.close());

  const get = (query: string) => t.http().get(`/store/products?${query}`);

  /** Every page, by following nextCursor: the names on each. */
  async function walk(query: string, limit: number): Promise<string[][]> {
    const pages: string[][] = [];
    let after = '';
    for (let guard = 0; guard < 50; guard++) {
      const { body } = await get(`${query}&limit=${limit}${after}`).expect(200);
      pages.push((body.data as { name: string }[]).map(({ name }) => name));
      expect(body.hasMore).toBe(body.nextCursor !== null);
      if (!body.hasMore) return pages;
      after = `&after=${encodeURIComponent(body.nextCursor as string)}`;
    }
    throw new Error('walk did not end');
  }

  const priced = (name: string, price: number): FilterProduct => ({
    name,
    price,
    variants: ['6-9m blue'],
  });
  /** Every size is switched off: it is on the list, without a price. */
  const unpriced = (name: string): FilterProduct => ({
    name,
    variants: ['6-9m blue off'],
  });

  describe('a small shop', () => {
    beforeEach(() =>
      shop.add(
        priced('Middle', 20_000),
        unpriced('No price'),
        priced('Dear', 30_000),
        priced('Cheap', 10_000),
      ),
    );

    it('cheapest first, most expensive first; without a price: always last', async () => {
      expect(await shop.names('sort=price_asc')).toEqual([
        'Cheap',
        'Middle',
        'Dear',
        'No price',
      ]);
      expect(await shop.names('sort=price_desc')).toEqual([
        'Dear',
        'Middle',
        'Cheap',
        'No price',
      ]);
    });

    it('newest first is still the order when nothing is asked', async () => {
      const newest = ['Middle', 'No price', 'Dear', 'Cheap'];
      expect(await shop.names('')).toEqual(newest);
      expect(await shop.names('sort=newest')).toEqual(newest);
    });

    it('works together with the filters', async () => {
      expect(await shop.names('sort=price_desc&maxPrice=20000')).toEqual([
        'Middle',
        'Cheap',
      ]);
      expect(await shop.names('sort=price_asc&size=6-9m')).toEqual([
        'Cheap',
        'Middle',
        'Dear',
      ]);
    });

    it('works together with a search', async () => {
      await shop.add(priced('Cheap bear', 5_000), priced('Dear bear', 40_000));
      expect(await shop.names('sort=price_desc&search=bear')).toEqual([
        'Dear bear',
        'Cheap bear',
      ]);
    });

    it('sorting by stock is only for the admin: it would tell how much we have', async () => {
      await get('sort=stock_desc').expect(400);
      await get('sort=cheap').expect(400);
    });

    it('a bookmark belongs to its order: another one is a clear 400', async () => {
      const cursorOf = async (sort: string) =>
        encodeURIComponent(
          (await get(`${sort}&limit=1`).expect(200)).body.nextCursor as string,
        );
      const cheapest = await cursorOf('sort=price_asc');
      const newest = await cursorOf('');
      for (const wrong of [
        `sort=price_desc&after=${cheapest}`,
        `after=${cheapest}`,
        `sort=price_asc&after=${newest}`,
        'sort=price_asc&after=garbage',
      ]) {
        const { body } = await get(wrong).expect(400);
        expect(body.code).toBe('INVALID_CURSOR');
      }
    });

    it('page numbers (old app versions) know only newest first', async () => {
      await get('page=1&sort=newest').expect(200);
      const { body } = await get('page=1&sort=price_asc').expect(400);
      expect(body.code).toBe('INVALID_PAGINATION');
    });

    it('the numbers beside the filters accept the same address', async () => {
      const { body } = await t
        .http()
        .get('/store/filters?sort=price_asc')
        .expect(200);
      expect(body.data.total).toBe(4);
    });
  });

  it.each(['price_asc', 'price_desc'])(
    'page after page, %s: every product once, also with equal prices',
    async (sort) => {
      const products = Array.from({ length: 17 }, (_, i) =>
        priced(`P${i}`, 10_000 * (1 + (i % 3))),
      );
      await shop.add(...products, ...['A', 'B', 'C', 'D', 'E'].map(unpriced));
      const priceOf = new Map(products.map((p) => [p.name, p.price ?? 0]));

      // 4 on a page: pages end between equal prices, exactly at the last
      // price, and in the middle of the ones without.
      for (const limit of [4, 17, 5]) {
        const pages = await walk(`sort=${sort}`, limit);
        const names = pages.flat();
        expect(new Set(names).size).toBe(22);
        expect(names).toHaveLength(22);
        expect(pages.slice(0, -1).every((page) => page.length === limit)).toBe(
          true,
        );
        const prices = names.slice(0, 17).map((name) => priceOf.get(name) ?? 0);
        const sorted = [...prices].sort((a, b) =>
          sort === 'price_asc' ? a - b : b - a,
        );
        expect(prices).toEqual(sorted);
        expect(names.slice(17).sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
      }
    },
  );
});
