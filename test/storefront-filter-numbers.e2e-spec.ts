import { AgeGroup } from '../src/attributes/option-lists';
import { STARTER_LISTS } from '../src/attributes/starter-lists';
import { type FilterProduct, filterShop } from './utils/filter-shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

type Row = { key: string; count: number } & Record<string, unknown>;
interface Numbers {
  total: number;
  sizes: Row[];
  colors: Row[];
  ages: Row[];
  genders: Row[];
  seasons: Row[];
  price: { min: number | null; max: number | null };
}

/**
 * The website, Step 2: the number beside each choice. It says how many
 * products the shopper would see after picking it.
 */
describe('The numbers beside the filters (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof filterShop>;
  let lists: { size: string; color: string };

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = filterShop(t);
    lists = await shop.lists();
  });
  afterAll(() => t.close());

  const numbers = async (query = ''): Promise<Numbers> =>
    (await t.http().get(`/store/filters?${query}`).expect(200)).body.data;
  /** Only the choices with products: { blue: 2 }. */
  const some = (rows: Row[]) =>
    Object.fromEntries(
      rows.filter(({ count }) => count).map(({ key, count }) => [key, count]),
    );

  it('an empty shop: the whole lists, in order, with both names and 0', async () => {
    const answer = await numbers();
    expect(answer.sizes.map(({ key }) => key)).toEqual(
      STARTER_LISTS.size.values.map(({ key }) => key),
    );
    expect(answer.sizes[2]).toEqual({
      key: '6-9m',
      name: '6-9 months',
      nameAr: '6-9 شهور',
      order: 3,
      ageGroup: '6-12m',
      minHeightCm: null,
      maxHeightCm: null,
      count: 0,
    });
    expect(answer.colors.find(({ key }) => key === 'light-blue')).toEqual({
      key: 'light-blue',
      name: 'Light Blue',
      nameAr: 'لبني',
      order: 12,
      hex: '#BFE3F7',
      count: 0,
    });
    expect(answer.ages.map(({ key }) => key)).toEqual(Object.values(AgeGroup));
    expect(answer).toMatchObject({
      total: 0,
      price: { min: null, max: null },
    });
  });

  it('counts products, not variants', async () => {
    await shop.add(
      { name: 'A', variants: ['6-9m blue', '6-9m pink', '9-12m blue'] },
      { name: 'B', variants: ['6-9m blue off', '2-3y blue'] },
      { name: 'C', variants: ['- -'] },
      { name: 'Draft', variants: ['6-9m blue'], status: 'draft' },
    );
    const answer = await numbers();
    expect(answer.total).toBe(3);
    expect(some(answer.sizes)).toEqual({ '6-9m': 1, '9-12m': 1, '2-3y': 1 });
    expect(some(answer.colors)).toEqual({ blue: 2, pink: 1 });
    // Two sizes of one age: still one product.
    expect(some(answer.ages)).toEqual({ '6-12m': 1, '1-3y': 1 });
  });

  it("a filter's own numbers ignore it, the others respect it", async () => {
    await shop.add(
      { name: 'A', variants: ['6-9m blue'], gender: 'girl', price: 1000 },
      { name: 'B', variants: ['6-9m red'], gender: 'boy', price: 2000 },
      { name: 'C', variants: ['2-3y blue'], gender: 'both', price: 3000 },
    );
    const answer = await numbers('color=blue&maxPrice=2500');
    expect(answer.total).toBe(1);
    expect(some(answer.colors)).toEqual({ blue: 1, red: 1 }); // C is too dear
    expect(some(answer.sizes)).toEqual({ '6-9m': 1 });
    expect(answer.price).toEqual({ min: 1000, max: 3000 }); // the blue ones
    expect(some((await numbers()).genders)).toEqual({
      girl: 2,
      boy: 2,
      both: 1,
    });
  });

  it('the size and its stock are of the same variant, here too', async () => {
    await shop.add({ name: 'A', variants: ['6-9m blue 0', '2-3y red'] });
    const answer = await numbers('inStock=true');
    expect(some(answer.sizes)).toEqual({ '2-3y': 1 });
    expect(some(answer.colors)).toEqual({ red: 1 });
    expect(some((await numbers('color=blue&inStock=true')).sizes)).toEqual({});
  });

  /**
   * The promise itself, checked on a mixed shop: ask for the numbers, then
   * pick every choice and count the list. (Not random: a failure can be
   * looked at again.)
   */
  it.each([
    '',
    'inStock=true',
    'size=6-9m,2-3y&inStock=true',
    'color=blue&size=6-9m',
    'age=6-12m&color=blue,red&inStock=true',
    'age=6-12m,1-3y&size=9-12m',
    'gender=girl&season=winter',
    'gender=boy&color=pink&minPrice=2000&maxPrice=6000&inStock=true',
    'hasDiscount=true&season=summer&age=1-3y',
    'search=bear&size=6-9m',
  ])(
    'every number is what the list shows after picking it: "%s"',
    async (q) => {
      const sizes = ['6-9m', '9-12m', '2-3y', '-'];
      const colors = ['blue', 'red', 'pink', '-', 'blue'];
      const states = ['', ' 0', '', ' off', ' 0'];
      await shop.add(
        ...Array.from({ length: 60 }, (_, i): FilterProduct => {
          const variant = (n: number) =>
            `${sizes[(i + n) % 4]} ${colors[(i * 3 + n * 2) % 5]}${states[(i * 7 + n) % 5]}` as FilterProduct['variants'][number];
          return {
            name: i % 3 ? `Bear ${i}` : `Star ${i}`,
            variants: [variant(0), variant(1), variant(i % 7)],
            gender: ['girl', 'boy', 'both', null][(i >> 1) % 4],
            season: ['summer', 'winter', 'all_year', null][(i >> 2) % 4],
            price: 1000 * (1 + (i % 8)),
            onSale: i % 4 === 0,
          };
        }),
      );
      const answer = await numbers(q);
      const count = async (query: URLSearchParams) =>
        (await shop.names(query.toString())).length;
      expect(answer.total).toBe(await count(new URLSearchParams(q)));

      const shown: Record<string, Record<string, number>> = {};
      const listed: typeof shown = {};
      for (const [field, rows] of [
        ['size', answer.sizes],
        ['color', answer.colors],
        ['age', answer.ages],
        ['gender', answer.genders],
        ['season', answer.seasons],
      ] as const) {
        shown[field] = some(rows);
        listed[field] = {};
        await Promise.all(
          rows.map(async ({ key }) => {
            const picked = new URLSearchParams(q);
            picked.set(field, key);
            const products = await count(picked);
            if (products) listed[field][key] = products;
          }),
        );
      }
      expect(shown).toEqual(listed);
    },
  );

  it('are kept for a minute, but a new name of a color shows at once', async () => {
    await shop.add({ name: 'A', variants: ['6-9m blue'] });
    expect((await numbers('size=6-9m,9-12m')).total).toBe(1);
    await shop.add({ name: 'B', variants: ['6-9m blue'] });
    // The same question, asked in another order: the same note.
    expect((await numbers('size=9-12m&size=6-9m')).total).toBe(1);
    expect((await numbers('size=6-9m')).total).toBe(2);

    await t
      .http()
      .patch(`/attributes/${lists.color}/values/blue`)
      .set(bearer(await t.loginAsAdmin()))
      .send({ nameAr: 'أزرق سماوي' })
      .expect(200);
    const { colors } = await numbers('size=6-9m,9-12m');
    expect(colors.find(({ key }) => key === 'blue')).toMatchObject({
      nameAr: 'أزرق سماوي',
      count: 1,
    });
  });

  it('refuses what the list refuses', async () => {
    await t.http().get('/store/filters?gender=girls').expect(400);
    await t.http().get('/store/filters?minPrice=5&maxPrice=1').expect(400);
  });

  it('a database without the lists still answers', async () => {
    await t.getModel('Attribute').deleteMany({});
    expect(await numbers('age=0-3m')).toMatchObject({
      total: 0,
      sizes: [],
      colors: [],
    });
  });
});
