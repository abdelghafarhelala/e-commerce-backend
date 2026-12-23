import { captureQueries } from './utils/query-plans';
import { getConnectionToken } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { migration as fillSearchText } from '../src/database/migrations/2026-12-15-product-search-text';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * The website, Step 1: a product has an Arabic and an English name and
 * description, like a category. Search finds both. An order keeps both names
 * as they were on the day of buying.
 */
describe('Products in two languages (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
  });
  afterAll(() => t.close());

  const update = (id: string, body: object) =>
    t.http().patch(`/products/${id}`).set(shop.admin()).send(body);

  /** Made as today's dashboard does it (English only), then given its Arabic. */
  async function bearPajamas() {
    const p = await shop.product({ name: 'Bear Cotton Pajamas' });
    const res = await update(p.productId, {
      nameAr: '  بيجامة قطن دبدوب ',
      descriptionAr: 'قطن ناعم',
    }).expect(200);
    return { ...p, slug: res.body.data.slug as string, saved: res.body.data };
  }

  const found = async (path: string) => {
    const res = await t.http().get(path).expect(200);
    return (res.body.data as { name: string }[]).map((p) => p.name);
  };
  const search = (q: string) =>
    found(`/store/products?search=${encodeURIComponent(q)}`);
  const suggest = (q: string) =>
    found(`/store/products/suggest?q=${encodeURIComponent(q)}`);

  it('are saved (trimmed) and shown to the admin and the shopper', async () => {
    const p = await bearPajamas();
    expect(p.saved).toMatchObject({
      name: 'Bear Cotton Pajamas',
      nameAr: 'بيجامة قطن دبدوب',
      descriptionAr: 'قطن ناعم',
    });
    const page = await t.http().get(`/store/products/${p.slug}`).expect(200);
    expect(page.body.data).toMatchObject({
      nameAr: 'بيجامة قطن دبدوب',
      descriptionAr: 'قطن ناعم',
    });
  });

  it('can be sent when the product is made', async () => {
    const category = await t.createCategory(
      await t.loginAsAdmin(),
      'Made at once',
    );
    const res = await t
      .http()
      .post('/products')
      .set(shop.admin())
      .send({
        name: 'Socks',
        nameAr: 'شراب',
        descriptionAr: 'ناعم',
        category,
        status: 'published',
        price: 1000,
      })
      .expect(201);
    expect(res.body.data).toMatchObject({
      nameAr: 'شراب',
      descriptionAr: 'ناعم',
    });
    expect(await search('شراب')).toEqual(['Socks']);
  });

  it('are optional: without them nameAr is null; null removes it, spaces are a 400', async () => {
    const { productId } = await shop.product({ name: 'Plain' });
    const old = await t
      .http()
      .get(`/products/${productId}`)
      .set(shop.admin())
      .expect(200);
    expect(old.body.data.nameAr).toBeNull();
    await update(productId, { nameAr: '   ' }).expect(400);

    const p = await bearPajamas();
    const res = await update(p.productId, { nameAr: null }).expect(200);
    expect(res.body.data.nameAr).toBeNull();
    expect(await search('دبدوب')).toEqual([]);
    expect(await search('pajamas')).toEqual(['Bear Cotton Pajamas']);
  });

  describe('search', () => {
    it('finds both languages, also after only ONE of the names changed', async () => {
      const p = await bearPajamas();
      expect(await search('pajamas')).toEqual(['Bear Cotton Pajamas']);
      // ه instead of ة: spelling does not matter, as before.
      expect(await search('بيجامه دبدوب')).toEqual(['Bear Cotton Pajamas']);

      await update(p.productId, { name: 'Teddy Sleepsuit' }).expect(200);
      expect(await search('دبدوب')).toEqual(['Teddy Sleepsuit']);
      expect(await search('bear')).toEqual([]);

      await update(p.productId, { nameAr: 'سلوبيت أرنوب' }).expect(200);
      expect(await search('ارنوب')).toEqual(['Teddy Sleepsuit']);
      expect(await search('دبدوب')).toEqual([]);
      expect(await search('teddy')).toEqual(['Teddy Sleepsuit']);
    });

    it('suggests by the beginning of either name, and gives both', async () => {
      await bearPajamas();
      await shop.product({ name: 'بيجامة قديمة' }); // Arabic in `name`
      expect(await suggest('bear co')).toEqual(['Bear Cotton Pajamas']);
      expect((await suggest('بيجا')).sort()).toEqual(
        ['Bear Cotton Pajamas', 'بيجامة قديمة'].sort(),
      );
      const res = await t
        .http()
        .get(`/store/products/suggest?q=${encodeURIComponent('بيجامة قطن')}`)
        .expect(200);
      expect(res.body.data[0].nameAr).toBe('بيجامة قطن دبدوب');
    });

    it('an Arabic suggestion reads an index, not every product', async () => {
      await bearPajamas();
      const queries = await captureQueries(
        t.app.get<Connection>(getConnectionToken()),
        () =>
          t
            .http()
            .get(`/store/products/suggest?q=${encodeURIComponent('بيجا')}`)
            .expect(200),
      );
      const plans = queries
        .filter((q) => q.collection === 'products')
        .map((q) => q.plan)
        .join(' ');
      expect(plans).toContain('IXSCAN { status: 1, searchTextAr: 1 }');
      expect(plans).not.toContain('COLLSCAN');
    });

    it('running the old search migration again keeps the Arabic words', async () => {
      await bearPajamas();
      const db = t.app.get<Connection>(getConnectionToken()).db!;
      await fillSearchText.up({ db, log: () => undefined });
      expect(await search('دبدوب')).toEqual(['Bear Cotton Pajamas']);
    });
  });

  it('the cart shows the Arabic name; an order keeps it as it was', async () => {
    const p = await bearPajamas();
    const s = await shop.shopper();
    await shop.addToCart(s.token, p.variantId);
    const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
    expect(cart.body.data.items[0]).toMatchObject({
      name: 'Bear Cotton Pajamas',
      nameAr: 'بيجامة قطن دبدوب',
    });

    const placed = await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);
    await update(p.productId, { nameAr: 'اسم جديد' }).expect(200);
    const order = await t
      .http()
      .get(`/orders/${placed.body.data.orderNumber}`)
      .set(bearer(s.token))
      .expect(200);
    expect(order.body.data.items[0].nameAr).toBe('بيجامة قطن دبدوب');
  });

  it('a favourite shows both names', async () => {
    const p = await bearPajamas();
    const s = await shop.shopper();
    await t
      .http()
      .put(`/users/me/wishlist/${p.productId}`)
      .set(bearer(s.token))
      .expect(200);
    const list = await t
      .http()
      .get('/users/me/wishlist')
      .set(bearer(s.token))
      .expect(200);
    expect(list.body.data[0].nameAr).toBe('بيجامة قطن دبدوب');
  });
});
