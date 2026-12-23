import { Types } from 'mongoose';
import { filterShop } from './utils/filter-shop';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * The website, Step 2: the filters of the product list. In one filter "or",
 * between filters "and", and a size, its color and its stock always of the
 * SAME variant.
 */
describe('Storefront filters (e2e)', () => {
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

  describe('size, color and stock', () => {
    beforeEach(() =>
      shop.add(
        { name: 'Bear', variants: ['6-9m blue 0', '2-3y red'] },
        { name: 'Star', variants: ['6-9m blue', '9-12m blue'] },
        { name: 'Rose', variants: ['6-9m pink', '6-9m blue off'] },
        { name: 'Old', variants: ['- -'] }, // "XL", typed before the lists
      ),
    );

    it('one size; two sizes mean "or", with a comma or sent twice', async () => {
      expect(await shop.names('size=6-9m')).toEqual(['Bear', 'Star', 'Rose']);
      expect(await shop.names('size=9-12m,2-3y')).toEqual(['Bear', 'Star']);
      expect(await shop.names('size=9-12m&size=2-3y')).toEqual([
        'Bear',
        'Star',
      ]);
    });

    it('size and color are of the same variant', async () => {
      // Bear has blue, and has 2-3 years, but no blue one in 2-3 years.
      expect(await shop.names('size=2-3y&color=blue')).toEqual([]);
      expect(await shop.names('size=2-3y&color=blue,red')).toEqual(['Bear']);
      // Rose's blue one is switched off: nobody can choose it.
      expect(await shop.names('size=6-9m&color=blue')).toEqual([
        'Bear',
        'Star',
      ]);
    });

    it('"in stock" means in stock in the chosen size and color', async () => {
      // Bear is in stock, in another size.
      expect(await shop.names('inStock=true')).toEqual([
        'Bear',
        'Star',
        'Rose',
        'Old',
      ]);
      expect(await shop.names('size=6-9m&inStock=true')).toEqual([
        'Star',
        'Rose',
      ]);
      expect(await shop.names('color=blue&inStock=true')).toEqual(['Star']);
      expect(await shop.names('age=6-12m&inStock=true')).toEqual([
        'Star',
        'Rose',
      ]);
    });

    it('an age is every size in it; with a size, both must be true', async () => {
      expect(await shop.names('age=6-12m')).toEqual(['Bear', 'Star', 'Rose']);
      expect(await shop.names('age=1-3y,3-7y')).toEqual(['Bear']);
      expect(await shop.names('age=6-12m&size=9-12m')).toEqual(['Star']);
      expect(await shop.names('age=1-3y&size=9-12m')).toEqual([]);
    });

    it('an old product without a size is in the list, but in no size', async () => {
      expect(await shop.names('')).toContain('Old');
      expect(await shop.names('age=0-3m,3-6m,6-12m,1-3y,3-7y')).not.toContain(
        'Old',
      );
    });

    it('a size that is in no list finds nothing, and is not an error', async () => {
      expect(await shop.names('size=99y')).toEqual([]);
      expect(await shop.names('size=99y,2-3y')).toEqual(['Bear']);
    });

    it('an empty filter is a filter not used', async () => {
      expect(await shop.names('size=&color=&age=&gender=&season=,')).toEqual(
        await shop.names(''),
      );
    });

    it('works with cursor pages and with numbered pages', async () => {
      const first = await t
        .http()
        .get('/store/products?size=6-9m&limit=2')
        .expect(200);
      expect(first.body.hasMore).toBe(true);
      const second = await t
        .http()
        .get(`/store/products?size=6-9m&limit=2&after=${first.body.nextCursor}`)
        .expect(200);
      expect(second.body.data.map((p: { name: string }) => p.name)).toEqual([
        'Rose',
      ]);
      expect(second.body.hasMore).toBe(false);

      const page = await t
        .http()
        .get('/store/products?size=6-9m&limit=2&page=2')
        .expect(200);
      expect(page.body).toMatchObject({ page: 2, totalPages: 2 });
      expect(page.body.data).toHaveLength(1);
    });
  });

  describe('for whom, and which season', () => {
    beforeEach(() =>
      shop.add(
        { name: 'G', variants: [], gender: 'girl', season: 'summer' },
        { name: 'B', variants: [], gender: 'boy', season: 'winter' },
        { name: 'All', variants: [], gender: 'both', season: 'all_year' },
        { name: 'Old', variants: [] },
      ),
    );

    it('"both" is for a girl and for a boy', async () => {
      expect(await shop.names('gender=girl')).toEqual(['G', 'All']);
      expect(await shop.names('gender=boy')).toEqual(['B', 'All']);
      expect(await shop.names('gender=girl,boy')).toEqual(['G', 'B', 'All']);
      expect(await shop.names('gender=both')).toEqual(['All']);
    });

    it('"all year" is for summer and for winter', async () => {
      expect(await shop.names('season=summer')).toEqual(['G', 'All']);
      expect(await shop.names('season=winter')).toEqual(['B', 'All']);
      expect(await shop.names('season=all_year')).toEqual(['All']);
    });

    it('two filters mean "and"', async () => {
      expect(await shop.names('gender=girl&season=winter')).toEqual(['All']);
    });
  });

  it('works together with price, "on sale" and search', async () => {
    const size: `${string} ${string}`[] = ['6-9m blue'];
    await shop.add(
      { name: 'Bear pajamas', variants: size, price: 5000, onSale: true },
      { name: 'Star pajamas', variants: size, price: 9000 },
      { name: 'Bear hat', variants: ['2-3y blue'], price: 5000 },
    );
    expect(await shop.names('size=6-9m&maxPrice=6000')).toEqual([
      'Bear pajamas',
    ]);
    expect(await shop.names('size=6-9m&hasDiscount=true')).toEqual([
      'Bear pajamas',
    ]);
    expect(await shop.names('size=6-9m&search=bear')).toEqual(['Bear pajamas']);
  });

  it('a category also shows what is in its sub-categories, at any depth', async () => {
    const girls = await shop.category('Girls');
    const dresses = await shop.category('Dresses', girls);
    const party = await shop.category('Party', dresses);
    const boys = await shop.category('Boys');
    await shop.add(
      { name: 'In girls', variants: [], category: girls },
      { name: 'In party', variants: [], category: party },
      { name: 'In boys', variants: [], category: boys },
    );
    const inside = (id: Types.ObjectId) =>
      shop.names(`category=${id.toString()}`);
    expect(await inside(girls)).toEqual(['In girls', 'In party']);
    expect(await inside(dresses)).toEqual(['In party']);
    expect(await inside(boys)).toEqual(['In boys']);
    expect(await inside(new Types.ObjectId())).toEqual([]);
  });

  it('refuses an unknown choice and a very long list', async () => {
    for (const bad of [
      'gender=girls',
      'season=spring',
      'age=8-9y',
      `color=${Array.from({ length: 51 }, (_, i) => i).join(',')}`,
    ]) {
      await t.http().get(`/store/products?${bad}`).expect(400);
    }
  });
});
