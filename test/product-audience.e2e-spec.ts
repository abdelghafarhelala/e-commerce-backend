import { Types } from 'mongoose';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

/** The website, Step 1: for whom a product is, and for which season. */
describe('For whom, and which season (e2e)', () => {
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

  it('are saved, and shown to the shopper', async () => {
    const { productId } = await shop.product();
    const res = await update(productId, {
      gender: 'girl',
      season: 'winter',
    }).expect(200);
    expect(res.body.data).toMatchObject({ gender: 'girl', season: 'winter' });
    const page = await t
      .http()
      .get(`/store/products/${res.body.data.slug}`)
      .expect(200);
    expect(page.body.data).toMatchObject({ gender: 'girl', season: 'winter' });
  });

  it('can be sent when the product is made', async () => {
    const category = await t
      .getModel<{ _id: Types.ObjectId }>('Category')
      .findOne()
      .lean();
    const res = await t
      .http()
      .post('/products')
      .set(shop.admin())
      .send({
        name: 'Cap',
        category: String(category!._id),
        price: 1000,
        gender: 'both',
        season: 'all_year',
      })
      .expect(201);
    expect(res.body.data).toMatchObject({ gender: 'both', season: 'all_year' });
  });

  it('an old product without them still works: both are null', async () => {
    const { productId } = await shop.product();
    await t
      .getModel('Product')
      .collection.updateOne(
        { _id: new Types.ObjectId(productId) },
        { $unset: { gender: '', season: '' } },
      );
    const list = await t.http().get('/store/products').expect(200);
    expect(list.body.data[0]).toMatchObject({ gender: null, season: null });
  });

  it('null empties them; an unknown value is a 400', async () => {
    const { productId } = await shop.product();
    await update(productId, { gender: 'boy', season: 'summer' }).expect(200);
    await update(productId, { gender: 'girls' }).expect(400);
    await update(productId, { season: 'spring' }).expect(400);
    const res = await update(productId, { gender: null, season: null }).expect(
      200,
    );
    expect(res.body.data).toMatchObject({ gender: null, season: null });
  });
});
