import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Phase 6 follow-up: the brand filter matches a clean copy of the brand
 * (brandKey) exactly, so an index can find it. Same cleaning as search:
 * case, spaces, Arabic letter variants and vowel marks don't matter.
 *
 *   GET /store/products?brand=...     shoppers (published only)
 *   GET /products?brand=...           admin (every status)
 */
describe('Brand filter (e2e)', () => {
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
    for (const [name, brand] of [
      ['Phone A', 'ACME'],
      ['Phone B', '  Acme  '],
      ['Phone C', 'Acme Pro'],
      ['Tea Pot', 'أبو علي'],
      ['No Brand', undefined],
    ] as const) {
      ids[name] = (await shop.product({ name, brand })).productId;
    }
  });
  afterAll(() => t.close());

  const store = async (brand: string) => {
    const res = await t
      .http()
      .get(`/store/products?brand=${encodeURIComponent(brand)}`)
      .expect(200);
    return (res.body.data as { name: string }[]).map((p) => p.name).sort();
  };

  it('matches the whole brand, whatever the case or the spaces around it', async () => {
    expect(await store('acme')).toEqual(['Phone A', 'Phone B']);
    expect(await store(' ACME ')).toEqual(['Phone A', 'Phone B']);
    expect(await store('acme pro')).toEqual(['Phone C']);
  });

  it('does not match part of a brand', async () => {
    expect(await store('acm')).toEqual([]);
    expect(await store('pro')).toEqual([]);
  });

  it('Arabic: ignores alef forms and vowel marks', async () => {
    expect(await store('ابو علي')).toEqual(['Tea Pot']);
    expect(await store('أَبو عَلي')).toEqual(['Tea Pot']);
  });

  it('regex characters are just characters', async () => {
    expect(await store('.*')).toEqual([]);
  });

  it('after the admin changes the brand, the filter follows', async () => {
    await t
      .http()
      .patch(`/products/${ids['Phone C']}`)
      .set(shop.admin())
      .send({ brand: 'Zeta' })
      .expect(200);
    expect(await store('acme pro')).toEqual([]);
    expect(await store('zeta')).toEqual(['Phone C']);
  });

  it('shoppers never see drafts; the admin list does', async () => {
    await t
      .http()
      .patch(`/products/${ids['Phone A']}`)
      .set(shop.admin())
      .send({ status: 'draft' })
      .expect(200);
    expect(await store('acme')).toEqual(['Phone B']);

    const admin = await t
      .http()
      .get('/products?brand=acme')
      .set(shop.admin())
      .expect(200);
    expect(
      (admin.body.data as { name: string }[]).map((p) => p.name).sort(),
    ).toEqual(['Phone A', 'Phone B']);
  });

  it('the answer still shows the brand as the admin typed it', async () => {
    const res = await t.http().get(`/store/products?brand=acme`).expect(200);
    const brands = (res.body.data as { brand: string }[])
      .map((p) => p.brand)
      .sort();
    expect(brands).toEqual(['ACME', 'Acme']);
  });
});
