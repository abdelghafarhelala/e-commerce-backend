import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Phase 6, Step 6: search that uses an index, and works for Arabic.
 *
 *   GET /store/products?search=...          whole words, all of them
 *   GET /store/products/suggest?q=...       search-as-you-type (beginning)
 */
describe('Storefront search (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    for (const name of [
      'Blue Mug',
      'Red Mug',
      'Blue Plate',
      'أكواب سيراميك',
      'إبريق شاي',
      'مَكتبة خشب',
    ]) {
      ids[name] = (await shop.product({ name })).productId;
    }
  });
  afterAll(() => t.close());

  const search = async (q: string) => {
    const res = await t
      .http()
      .get(`/store/products?search=${encodeURIComponent(q)}`)
      .expect(200);
    return (res.body.data as { name: string }[]).map((p) => p.name).sort();
  };
  const suggest = async (q: string) => {
    const res = await t
      .http()
      .get(`/store/products/suggest?q=${encodeURIComponent(q)}`)
      .expect(200);
    return (res.body.data as { name: string }[]).map((p) => p.name);
  };

  describe('search (whole words)', () => {
    it('"mug" finds both mugs, whatever the case', async () => {
      expect(await search('mug')).toEqual(['Blue Mug', 'Red Mug']);
      expect(await search('MUG')).toEqual(['Blue Mug', 'Red Mug']);
    });

    it('several words: a product must have ALL of them', async () => {
      expect(await search('blue mug')).toEqual(['Blue Mug']);
    });

    it('"اكواب" (no hamza) finds "أكواب"; with vowel marks too', async () => {
      expect(await search('اكواب')).toEqual(['أكواب سيراميك']);
      expect(await search('أكواب')).toEqual(['أكواب سيراميك']);
      expect(await search('أَكْوَاب')).toEqual(['أكواب سيراميك']);
    });

    it('finds a name saved WITH vowel marks, typed without (and ة as ه)', async () => {
      expect(await search('مكتبة')).toEqual(['مَكتبة خشب']);
      expect(await search('مكتبه')).toEqual(['مَكتبة خشب']);
    });

    it('"ابريق" finds "إبريق"', async () => {
      expect(await search('ابريق')).toEqual(['إبريق شاي']);
    });

    it('part of a word is not a match here (that is what suggest is for)', async () => {
      expect(await search('mu')).toEqual([]);
    });

    it('a renamed product is found by its new name only', async () => {
      await t
        .http()
        .patch(`/products/${ids['Red Mug']}`)
        .set(shop.admin())
        .send({ name: 'Green Bowl' })
        .expect(200);
      expect(await search('bowl')).toEqual(['Green Bowl']);
      expect(await search('red')).toEqual([]);
    });

    it('characters that mean something in a pattern are just text', async () => {
      expect(await search('mug (')).toEqual(['Blue Mug', 'Red Mug']);
      expect(await search('.*')).toEqual([]);
    });

    it('drafts are never found', async () => {
      await t
        .http()
        .patch(`/products/${ids['Blue Plate']}`)
        .set(shop.admin())
        .send({ status: 'draft' })
        .expect(200);
      expect(await search('plate')).toEqual([]);
    });
  });

  describe('suggest (search as you type)', () => {
    it('"blue mu" suggests "Blue Mug"', async () => {
      expect(await suggest('blue mu')).toEqual(['Blue Mug']);
    });

    it('"b" suggests both blue products, in alphabetical order', async () => {
      expect(await suggest('b')).toEqual(['Blue Mug', 'Blue Plate']);
    });

    it('Arabic letter variants: "اكو" suggests "أكواب سيراميك"', async () => {
      expect(await suggest('اكو')).toEqual(['أكواب سيراميك']);
    });

    it('only matches the beginning: "mug" suggests nothing', async () => {
      expect(await suggest('mug')).toEqual([]);
    });

    it('answers small: at most 10, with only the names, slug and price', async () => {
      const res = await t.http().get('/store/products/suggest?q=b').expect(200);
      expect(Object.keys(res.body.data[0]).sort()).toEqual([
        'coverImage',
        'id',
        'minPrice',
        'name',
        'nameAr',
        'slug',
      ]);
    });

    it('an empty or missing q is a 400', async () => {
      await t.http().get('/store/products/suggest?q=').expect(400);
      await t.http().get('/store/products/suggest').expect(400);
    });
  });

  it('a product with an Arabic name gets an Arabic slug (this was a 500)', async () => {
    const res = await t
      .http()
      .get(`/products/${ids['أكواب سيراميك']}`)
      .set(shop.admin())
      .expect(200);
    expect(res.body.data.slug).toBe('أكواب-سيراميك');
    await t
      .http()
      .get(`/store/products/${encodeURIComponent('أكواب-سيراميك')}`)
      .expect(200);
  });

  it('the admin can search too', async () => {
    const res = await t
      .http()
      .get('/products?search=mug')
      .set(shop.admin())
      .expect(200);
    expect(res.body.data).toHaveLength(2);
  });
});
