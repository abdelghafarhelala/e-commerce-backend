import { Types } from 'mongoose';
import { useStarterLists } from './utils/lists';
import { shopHelpers } from './utils/shop';
import { imageUrls, readyUpload } from './utils/storage';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * The website, Step 1: a product's photo can belong to a color. Tapping
 * "blue" then shows the blue pajamas. Who may use which photo has not
 * changed: product-images.e2e-spec.ts.
 */
describe('Photos of a color (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let lists: { size: string; color: string };
  let category: string;
  let brown: string;
  let blue: string;
  let both: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    lists = await useStarterLists(t);
    category = String(
      (await t.getModel<{ _id: Types.ObjectId }>('Category').findOne().lean())!
        ._id,
    );
    brown = await readyUpload(t.getModel);
    blue = await readyUpload(t.getModel);
    both = await readyUpload(t.getModel);
  });
  afterAll(() => t.close());

  const create = (body: object) =>
    t
      .http()
      .post('/products')
      .set(shop.admin())
      .send({
        name: 'Bear Pajamas',
        category,
        status: 'published',
        imageIds: [brown, blue, both],
        variants: [
          { price: 1000, stock: 5, colorKey: 'brown' },
          { price: 1000, stock: 5, colorKey: 'blue' },
          { price: 1000, stock: 5, colorKey: 'red' },
        ],
        ...body,
      });
  const COLORS = () => [
    { imageId: brown, colorKey: 'brown' },
    { imageId: blue, colorKey: 'blue' },
  ];
  const update = (id: string, body: object) =>
    t.http().patch(`/products/${id}`).set(shop.admin()).send(body);
  const colorsOf = (product: { imageSet: { colorKey: string | null }[] }) =>
    product.imageSet.map(({ colorKey }) => colorKey);

  it('each photo says its color; null: a photo of every color', async () => {
    const res = await create({ imageColors: COLORS() }).expect(201);
    expect(res.body.data.imageColors).toEqual(COLORS());
    expect(colorsOf(res.body.data)).toEqual(['brown', 'blue', null]);
    const page = await t
      .http()
      .get(`/store/products/${res.body.data.slug}`)
      .expect(200);
    expect(page.body.data.imageSet[1]).toMatchObject({
      ...imageUrls(blue),
      colorKey: 'blue',
    });
  });

  it('are optional: without them every photo has null', async () => {
    const res = await create({}).expect(201);
    expect(res.body.data.imageColors).toEqual([]);
    expect(colorsOf(res.body.data)).toEqual([null, null, null]);
    await t
      .getModel('Product')
      .collection.updateOne({}, { $unset: { imageColors: '' } });
    const list = await t.http().get('/store/products').expect(200);
    expect(colorsOf(list.body.data[0])).toEqual([null, null, null]);
  });

  it('can be set later, changed and emptied, without sending the photos', async () => {
    const { id } = (await create({}).expect(201)).body.data;
    const set = await update(id, { imageColors: COLORS() }).expect(200);
    expect(colorsOf(set.body.data)).toEqual(['brown', 'blue', null]);
    const less = await update(id, {
      imageColors: [{ imageId: both, colorKey: 'blue' }],
    }).expect(200);
    expect(colorsOf(less.body.data)).toEqual([null, null, 'blue']);
    const none = await update(id, { imageColors: [] }).expect(200);
    expect(colorsOf(none.body.data)).toEqual([null, null, null]);
  });

  it('the dashboard of today sends only imageIds: photos keep their color, in any order', async () => {
    const { id } = (await create({ imageColors: COLORS() }).expect(201)).body
      .data;
    const moved = await update(id, { imageIds: [both, blue] }).expect(200);
    expect(colorsOf(moved.body.data)).toEqual([null, 'blue']);
    expect(moved.body.data.imageColors).toEqual([
      { imageId: blue, colorKey: 'blue' },
    ]);
    // Something else changes: nothing happens to the photos.
    const renamed = await update(id, { name: 'New' }).expect(200);
    expect(colorsOf(renamed.body.data)).toEqual([null, 'blue']);
  });

  it('a color that is not in the list: 400 UNKNOWN_COLOR, nothing saved', async () => {
    const bad = [{ imageId: blue, colorKey: 'blu' }];
    const res = await create({ imageColors: bad }).expect(400);
    expect(res.body).toMatchObject({
      code: 'UNKNOWN_COLOR',
      data: { colorKey: 'blu' },
    });
    const { id } = (await create({}).expect(201)).body.data;
    await update(id, { name: 'Changed', imageColors: bad }).expect(400);
    const now = await t
      .http()
      .get(`/products/${id}`)
      .set(shop.admin())
      .expect(200);
    expect(now.body.data.name).toBe('Bear Pajamas');
  });

  it("a photo that is not the product's: 400 IMAGE_NOT_ON_PRODUCT", async () => {
    const other = await readyUpload(t.getModel);
    const bad = [{ imageId: other, colorKey: 'blue' }];
    for (const res of [
      await create({ imageColors: bad }),
      await create({ imageIds: undefined, imageColors: bad }),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: 'IMAGE_NOT_ON_PRODUCT',
        data: { imageIds: [other] },
      });
    }
    const { id } = (await create({}).expect(201)).body.data;
    // Taken away in the same request.
    await update(id, {
      imageIds: [brown],
      imageColors: [{ imageId: blue, colorKey: 'blue' }],
    }).expect(400);
  });

  it('two colors for one photo, or a broken line, is a 400', async () => {
    for (const imageColors of [
      [
        { imageId: blue, colorKey: 'blue' },
        { imageId: blue, colorKey: 'red' },
      ],
      [{ imageId: 'nope', colorKey: 'blue' }],
      [{ imageId: blue }],
      ['blue'],
      [null],
      { imageId: blue, colorKey: 'blue' },
    ]) {
      await create({ imageColors }).expect(400);
    }
  });

  it("the cart and the order show the photo of the variant's color, else the cover", async () => {
    const { variants } = (await create({ imageColors: COLORS() }).expect(201))
      .body.data;
    const s = await shop.shopper();
    for (const { id } of variants) await shop.addToCart(s.token, id);
    const expected = [brown, blue, brown]; // no red photo: the cover
    const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
    expect(cart.body.data.items.map((i: { image: string }) => i.image)).toEqual(
      expected.map((id) => imageUrls(id).small),
    );
    const order = await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);
    // imageId too: the nightly cleanup keeps the files an order shows.
    expect(
      order.body.data.items.map((i: { image: string; imageId: string }) => [
        i.image,
        i.imageId,
      ]),
    ).toEqual(expected.map((id) => [imageUrls(id).small, id]));
  });

  it('a color that a photo has can not be removed from the list', async () => {
    await create({
      variants: undefined,
      price: 1000,
      imageColors: [{ imageId: blue, colorKey: 'blue' }],
    }).expect(201);
    const res = await t
      .http()
      .delete(`/attributes/${lists.color}/values/blue`)
      .set(shop.admin())
      .expect(409);
    expect(res.body).toMatchObject({
      code: 'ATTRIBUTE_VALUE_IN_USE',
      data: { variants: 0, products: 1 },
    });
  });
});
