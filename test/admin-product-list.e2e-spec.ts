import { createTestApp, TestContext } from './utils/test-app';

/**
 * The dashboard's product list: sort by date, price or stock, filter by
 * stock, and the four totals above the table.
 */
describe('Admin product list (e2e)', () => {
  let t: TestContext;
  let admin: Record<string, string>;
  let categoryId: string;

  /** [price, stock, isActive] of each size. The warning limit is 5. */
  type Size = [price: number, stock: number, isActive?: boolean];

  async function create(
    name: string,
    status: string,
    sizes: Size[],
    extra: Record<string, unknown> = {},
  ) {
    await t
      .http()
      .post('/products')
      .set(admin)
      .send({
        name,
        category: categoryId,
        status,
        ...extra,
        variants: sizes.map(([price, stock, isActive = true], i) => ({
          price,
          stock,
          isActive,
          options: { size: `${i}` },
        })),
      })
      .expect(201);
  }

  const list = async (query: string) => {
    const res = await t.http().get(`/products?${query}`).set(admin).expect(200);
    return {
      names: res.body.data.map((p: { name: string }) => p.name) as string[],
      totalPages: res.body.meta?.totalPages ?? res.body.totalPages,
      data: res.body.data,
    };
  };

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
    const token = await t.loginAsAdmin();
    admin = { Authorization: `Bearer ${token}` };
    categoryId = await t.createCategory(token, 'Pajamas');
    // Oldest first.
    await create('Plenty', 'published', [
      [30000, 40],
      [10000, 20],
    ]);
    await create('One low', 'published', [
      [20000, 50],
      [20000, 5], // exactly the limit: already low
    ]);
    await create('Sold out', 'draft', [[50000, 0]]);
    await create('Hidden', 'published', [[1000, 99, false]]);
    await create('Old', 'archived', [[40000, 3]]);
  });
  afterAll(() => t.close());

  it('sorts by date', async () => {
    const oldest = ['Plenty', 'One low', 'Sold out', 'Hidden', 'Old'];
    expect((await list('sort=oldest')).names).toEqual(oldest);
    expect((await list('sort=newest')).names).toEqual([...oldest].reverse());
    expect((await list('')).names).toEqual([...oldest].reverse());
  });

  it('sorts by price; a product with no price is last both ways', async () => {
    expect((await list('sort=price_asc')).names).toEqual([
      'Plenty', // from 100.00
      'One low',
      'Old',
      'Sold out',
      'Hidden',
    ]);
    expect((await list('sort=price_desc')).names).toEqual([
      'Sold out',
      'Old',
      'One low',
      'Plenty',
      'Hidden',
    ]);
  });

  it('sorts by the stock of all active sizes; nothing for sale is last', async () => {
    expect((await list('sort=stock_desc')).names).toEqual([
      'Plenty', // 60
      'One low', // 55
      'Old', // 3
      'Sold out',
      'Hidden', // 99, but switched off
    ]);
    expect((await list('sort=stock_asc')).names).toEqual([
      'Sold out',
      'Old',
      'One low',
      'Plenty',
      'Hidden',
    ]);
  });

  it('filters by stock', async () => {
    expect((await list('stock=in&sort=oldest')).names).toEqual([
      'Plenty',
      'One low',
      'Old',
    ]);
    // One low size is enough, even when the others have plenty.
    expect((await list('stock=low')).names).toEqual(['Old', 'One low']);
    expect((await list('stock=out')).names).toEqual(['Sold out']);
  });

  it('"newest" is the creation date here too, not the order of the ids', async () => {
    const products = t.getModel<Record<string, unknown>>('Product');
    const old = await products.findOne({ name: 'Old' }).lean();
    const set = (createdAt: unknown) =>
      products.collection.updateOne({ name: 'Old' }, { $set: { createdAt } });
    await set(new Date('2020-01-01'));
    expect((await list('stock=low')).names).toEqual(['One low', 'Old']);
    await set(old!.createdAt);
  });

  it('works together with the other filters and with pages', async () => {
    expect(
      (await list('stock=in&status=published&minPrice=15000')).names,
    ).toEqual(['One low']);
    expect((await list('search=plenty&sort=stock_desc')).names).toEqual([
      'Plenty',
    ]);

    const second = await list('sort=stock_desc&limit=2&page=2');
    expect(second.names).toEqual(['Old', 'Sold out']);
    expect(second.totalPages).toBe(3);
    const none = await list('stock=low&status=draft');
    expect(none.names).toEqual([]);
    expect(none.totalPages).toBe(1);
  });

  it('gives the same product as the plain list does', async () => {
    const [plain] = (await list('search=plenty')).data;
    const [sorted] = (await list('search=plenty&sort=stock_desc')).data;
    expect(sorted).toEqual(plain);
    expect(sorted.category.name).toBe('Pajamas');
    expect(sorted.variants).toHaveLength(2);
  });

  it('finds a product while its name is being typed', async () => {
    expect((await list('search=ple')).names).toEqual(['Plenty']);
    expect((await list('search=LO&sort=stock_desc')).names).toEqual([
      'One low',
    ]);
    // All the words, in any order.
    expect((await list('search=low o')).names).toEqual(['One low']);
    expect((await list('search=low x')).names).toEqual([]);
    // The beginning of a word, not its middle. And never a pattern.
    expect((await list('search=lenty')).names).toEqual([]);
    expect((await list('search=.*')).names).toEqual([]);
  });

  it('customers still search for whole words', async () => {
    for (const paging of ['', '&page=1']) {
      const res = await t
        .http()
        .get(`/store/products?search=ple${paging}`)
        .expect(200);
      expect(res.body.data).toEqual([]);
    }
  });

  it('refuses words it does not know', async () => {
    for (const query of ['sort=cheapest', 'stock=many']) {
      await t.http().get(`/products?${query}`).set(admin).expect(400);
    }
  });

  it('customers can not sort or filter by stock: it would tell them how much there is', async () => {
    const names = async (query: string) =>
      (
        await t.http().get(`/store/products?${query}`).expect(200)
      ).body.data.map((p: { name: string }) => p.name);
    const all = await names('');
    expect(all).toEqual(['Hidden', 'One low', 'Plenty']);
    for (const paging of ['', '&page=1']) {
      // An order the shop doesn't have is refused...
      await t
        .http()
        .get(`/store/products?sort=stock_desc${paging}`)
        .expect(400);
      // ...and a filter it doesn't know is dropped, with the old paging too.
      expect(await names(`stock=low${paging}`)).toEqual(all);
    }
  });

  it('the totals leave out archived products and switched-off sizes', async () => {
    const res = await t.http().get('/products/totals').set(admin).expect(200);
    expect(res.body.data).toEqual({
      total: 4,
      inStock: 2, // One low is in stock too
      lowStock: 1,
      // 40*300 + 20*100 + 55*200 = 25,000 EGP, at the full price
      inventoryValue: 2500000,
      highestPrice: 50000, // of the cheapest sizes, like the price filter
    });
  });

  it('nothing has a price: the highest one is 0', async () => {
    const products = t.getModel<{ minPrice: number | null }>('Product');
    const prices = await products.find({}, { minPrice: 1 }).lean();
    await products.updateMany({}, { $set: { minPrice: null } });
    const res = await t.http().get('/products/totals').set(admin).expect(200);
    expect(res.body.data.highestPrice).toBe(0);
    for (const { _id, minPrice } of prices) {
      await products.updateOne({ _id }, { $set: { minPrice } });
    }
  });

  it('the totals of an empty shop are zeros', async () => {
    await t.getModel('ProductVariant').deleteMany({});
    await t.getModel('Product').deleteMany({});
    const res = await t.http().get('/products/totals').set(admin).expect(200);
    expect(res.body.data).toEqual({
      total: 0,
      inStock: 0,
      lowStock: 0,
      inventoryValue: 0,
      highestPrice: 0,
    });
  });
});
