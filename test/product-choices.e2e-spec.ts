import { getConnectionToken } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { migration } from '../src/database/migrations/2026-12-23-product-choices';
import type { ProductChoice } from '../src/products/product-summary';
import { ProductSummaryService } from '../src/products/product-summary.service';
import { useStarterLists } from './utils/lists';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * The website, Step 2: `choices` on a product is a copy of its variants'
 * sizes and colors. A copy can go stale, so: one test per way to change it.
 * (Prices and the product's own "in stock": product-summary.e2e-spec.ts.)
 */
describe('The sizes and colors copied on a product (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let lists: { size: string; color: string };
  let category: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    lists = await useStarterLists(t);
    shop = shopHelpers(t);
    await shop.init();
    category = await t.createCategory(
      shop.admin().Authorization.replace('Bearer ', ''),
      'Pajamas',
    );
  });
  afterAll(() => t.close());

  const products = () =>
    t.app.get<Connection>(getConnectionToken()).db!.collection('products');

  /** "3-6m blue yes": short, so a test reads in one line. */
  const choicesOf = async (id: string) => {
    const product = await products().findOne({ _id: new Types.ObjectId(id) });
    return (product!.choices as ProductChoice[]).map(
      ({ sizeKey, colorKey, inStock }) =>
        `${sizeKey} ${colorKey} ${inStock ? 'yes' : 'no'}`,
    );
  };

  const pajamas = async (...variants: object[]) => {
    const res = await t
      .http()
      .post('/products')
      .set(shop.admin())
      .send({ name: 'Pajamas', category, status: 'published', variants })
      .expect(201);
    return {
      id: res.body.data.id as string,
      slug: res.body.data.slug as string,
      variants: (res.body.data.variants as { id: string }[]).map((v) => v.id),
    };
  };
  const blue = { sizeKey: '3-6m', colorKey: 'blue', price: 1000, stock: 1 };

  it('is filled with a new product, and is not shown by the API', async () => {
    const { id, slug } = await pajamas(blue, { ...blue, sizeKey: '6-9m' });
    expect(await choicesOf(id)).toEqual(['3-6m blue yes', '6-9m blue yes']);
    const pages = [
      await t.http().get('/store/products').expect(200),
      await t.http().get(`/store/products/${slug}`).expect(200),
      await t.http().get(`/products/${id}`).set(shop.admin()).expect(200),
    ];
    for (const page of pages) {
      expect(JSON.stringify(page.body)).not.toContain('"choices"');
    }
  });

  it('follows a variant that is added, changed, switched off or deleted', async () => {
    const { id, variants } = await pajamas(blue);
    const path = `/products/${id}/variants`;
    const added = await t
      .http()
      .post(path)
      .set(shop.admin())
      .send({ ...blue, colorKey: 'pink', stock: 0 })
      .expect(201);
    expect(await choicesOf(id)).toEqual(['3-6m blue yes', '3-6m pink no']);

    const change = (body: object) =>
      t
        .http()
        .patch(`${path}/${variants[0]}`)
        .set(shop.admin())
        .send(body)
        .expect(200);
    await change({ sizeKey: '2-3y' });
    expect(await choicesOf(id)).toEqual(['2-3y blue yes', '3-6m pink no']);
    await change({ isActive: false });
    expect(await choicesOf(id)).toEqual(['3-6m pink no']);
    await change({ isActive: true });
    await t
      .http()
      .delete(`${path}/${added.body.data.id}`)
      .set(shop.admin())
      .expect(200);
    expect(await choicesOf(id)).toEqual(['2-3y blue yes']);
  });

  it('one size sold out, while the product still has another one', async () => {
    const { id, variants } = await pajamas(blue, { ...blue, sizeKey: '6-9m' });
    const shopper = await shop.shopper();
    await shop.addToCart(shopper.token, variants[0]);
    await shop
      .checkout(shopper.token, {
        addressId: shopper.addressId,
        expectedTotal: await shop.shownTotal(shopper.token),
      })
      .expect(201);
    expect(await choicesOf(id)).toEqual(['3-6m blue no', '6-9m blue yes']);

    await t
      .http()
      .post(`/products/variants/${variants[0]}/inventory/adjust`)
      .set(shop.admin())
      .send({ quantity: 4 })
      .expect(201);
    expect(await choicesOf(id)).toEqual(['3-6m blue yes', '6-9m blue yes']);
  });

  it('a new size in the list is picked for typed texts, here too', async () => {
    const { id } = await pajamas({
      options: { size: 'XL' },
      price: 1000,
      stock: 1,
    });
    expect(await choicesOf(id)).toEqual([]);
    await t
      .http()
      .post(`/attributes/${lists.size}/values`)
      .set(shop.admin())
      .send({ key: 'xl', name: 'XL', nameAr: 'كبير', ageGroup: '3-7y' })
      .expect(201);
    expect(await choicesOf(id)).toEqual(['xl null yes']);
  });

  it('the migration fills old products; a second run changes nothing', async () => {
    const { id } = await pajamas(blue);
    await products().updateMany({}, { $unset: { choices: '' } });
    const run = async () => {
      const lines: string[] = [];
      await migration.up({
        app: t.app,
        db: t.app.get<Connection>(getConnectionToken()).db!,
        log: (line) => lines.push(line),
      });
      return lines.join();
    };
    expect(await run()).toBe('1 checked, 1 filled or fixed');
    expect(await choicesOf(id)).toEqual(['3-6m blue yes']);
    expect(await run()).toBe('1 checked, 0 filled or fixed');
  });

  it('the nightly check repairs a wrong copy', async () => {
    const { id } = await pajamas(blue);
    await products().updateMany({}, { $set: { 'choices.$[].inStock': false } });
    const result = await t.app
      .get(ProductSummaryService)
      .checkAll({ logDifferences: false });
    expect(result).toEqual({ checked: 1, fixed: 1 });
    expect(await choicesOf(id)).toEqual(['3-6m blue yes']);
  });
});
