import { getConnectionToken } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { useStarterLists } from './utils/lists';
import { countQueries } from './utils/query-plans';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * The website, Step 1: a variant picks its size and color from the lists
 * (sizeKey, colorKey). The dashboard that is online today still sends typed
 * text in `options`: that keeps working, and finds its listed value when the
 * text is exactly one.
 */
describe('Variants pick a size and a color (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let lists: { size: string; color: string };
  let category: string;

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
  });
  afterAll(() => t.close());

  const create = (variants: object[]) =>
    t.http().post('/products').set(shop.admin()).send({
      name: 'Bear Pajamas',
      nameAr: 'بيجامة دبدوب',
      category,
      status: 'published',
      variants,
    });
  /** One product with one variant: the answer's product and variant. */
  async function made(variant: object) {
    const res = await create([{ price: 1000, stock: 5, ...variant }]).expect(
      201,
    );
    return {
      product: res.body.data,
      variant: res.body.data.variants[0],
      change: (body: object) =>
        t
          .http()
          .patch(
            `/products/${res.body.data.id}/variants/${res.body.data.variants[0].id}`,
          )
          .set(shop.admin())
          .send(body),
    };
  }

  const SIZE = {
    key: '6-9m',
    name: '6-9 months',
    nameAr: '6-9 شهور',
    order: 3,
    ageGroup: '6-12m',
    minHeightCm: null,
    maxHeightCm: null,
  };
  const BLUE = {
    key: 'blue',
    name: 'Blue',
    nameAr: 'أزرق',
    order: 13,
    hex: '#2F6FB7',
  };

  describe('the new way: sizeKey and colorKey', () => {
    it('answers the whole size and color, and fills `options` for the dashboard', async () => {
      const { product, variant } = await made({
        sizeKey: '6-9m',
        colorKey: 'blue',
        options: { material: 'cotton' },
      });
      const shown = {
        sizeKey: '6-9m',
        colorKey: 'blue',
        size: SIZE,
        color: BLUE,
        options: { material: 'cotton', size: '6-9 months', color: 'Blue' },
      };
      expect(variant).toMatchObject(shown);
      expect(variant.sku).toBe('BEAR_PAJAMAS_BLUE_COTTON_6_9_MONTHS');

      const page = await t
        .http()
        .get(`/store/products/${product.slug}`)
        .expect(200);
      expect(page.body.data.variants[0]).toMatchObject(shown);
      const list = await t.http().get('/store/products').expect(200);
      expect(list.body.data[0].variants[0]).toMatchObject(shown);
    });

    it('a new variant too', async () => {
      const { product } = await made({});
      const res = await t
        .http()
        .post(`/products/${product.id}/variants`)
        .set(shop.admin())
        .send({ price: 1000, sizeKey: '2-3y' })
        .expect(201);
      expect(res.body.data.size.nameAr).toBe('2-3 سنين');
      expect(res.body.data.color).toBeNull();
    });

    it.each([
      [{ sizeKey: '6-9M' }, 'UNKNOWN_SIZE', { sizeKey: '6-9M' }],
      [{ colorKey: 'blu' }, 'UNKNOWN_COLOR', { colorKey: 'blu' }],
    ])(
      '%j is refused with a code, and nothing is saved',
      async (keys, code, data) => {
        const refused = await create([{ price: 1000, ...keys }]).expect(400);
        expect(refused.body).toMatchObject({ code, data });
        expect(await t.getModel('Product').countDocuments()).toBe(0);

        const { change, product } = await made({});
        expect((await change(keys).expect(400)).body.code).toBe(code);
        const added = await t
          .http()
          .post(`/products/${product.id}/variants`)
          .set(shop.admin())
          .send({ price: 1000, ...keys })
          .expect(400);
        expect(added.body.code).toBe(code);
      },
    );

    it('wins over a text in `options` that says something else', async () => {
      const { variant } = await made({
        sizeKey: '6-9m',
        options: { size: '2-3 years' },
      });
      expect(variant).toMatchObject({
        sizeKey: '6-9m',
        options: { size: '6-9 months' },
      });
    });

    it('can change one and keep the other; null empties it', async () => {
      const { change } = await made({ sizeKey: '6-9m', colorKey: 'blue' });
      const other = await change({ sizeKey: '9-12m' }).expect(200);
      expect(other.body.data).toMatchObject({
        sizeKey: '9-12m',
        colorKey: 'blue',
        options: { size: '9-12 months', color: 'Blue' },
      });
      const none = await change({ colorKey: null }).expect(200);
      expect(none.body.data).toMatchObject({ colorKey: null, color: null });
      expect(none.body.data.options).toEqual({ size: '9-12 months' });
    });
  });

  describe('the old way: typed text (the dashboard of today)', () => {
    it('a text that is exactly a listed value finds it, and stays as typed', async () => {
      const { variant } = await made({
        options: { size: '6-9 شهور', color: 'blue' },
      });
      expect(variant).toMatchObject({
        sizeKey: '6-9m',
        colorKey: 'blue',
        options: { size: '6-9 شهور', color: 'blue' },
      });
    });

    it('any other text is still saved: just no size and no color', async () => {
      const { variant, change } = await made({
        options: { size: 'XL', color: 'Rainbow' },
      });
      expect(variant).toMatchObject({
        sizeKey: null,
        colorKey: null,
        size: null,
        color: null,
        options: { size: 'XL', color: 'Rainbow' },
      });
      // Emptying what is empty already does not delete the typed text.
      const same = await change({ sizeKey: null, price: 2000 }).expect(200);
      expect(same.body.data.options).toEqual({ size: 'XL', color: 'Rainbow' });
    });

    it('changing the text changes the size; changing only the price does not', async () => {
      const { change } = await made({ options: { size: '6-9 months' } });
      const price = await change({ price: 2000 }).expect(200);
      expect(price.body.data.sizeKey).toBe('6-9m');
      const text = await change({ options: { size: 'XL' } }).expect(200);
      expect(text.body.data.sizeKey).toBeNull();
      const back = await change({ options: { size: '2-3 years' } }).expect(200);
      expect(back.body.data.sizeKey).toBe('2-3y');
    });

    it('when the shop adds that text to the list, its variants get it at once', async () => {
      const { slug } = (
        await create([
          { price: 1000, options: { size: 'xl', color: 'blue' } },
          { price: 1000, options: { size: 'XXL' } },
        ]).expect(201)
      ).body.data;
      const read = async () =>
        (await t.http().get(`/store/products/${slug}`).expect(200)).body.data
          .variants;
      expect((await read())[0].size).toBeNull(); // cached now
      await t
        .http()
        .post(`/attributes/${lists.size}/values`)
        .set(shop.admin())
        .send({ name: 'XL', nameAr: 'كبير', ageGroup: '3-7y' })
        .expect(201);
      const [xl, xxl] = await read();
      expect(xl).toMatchObject({
        sizeKey: 'xl',
        size: { nameAr: 'كبير' },
        colorKey: 'blue',
        options: { size: 'xl' },
      });
      expect(xxl.size).toBeNull();
    });

    it('works in a shop that has no lists yet', async () => {
      await t.getModel('Attribute').deleteMany({});
      const { variant } = await made({ options: { size: '6-9 months' } });
      expect(variant).toMatchObject({ sizeKey: null, size: null });
      const res = await create([{ price: 1000, sizeKey: '6-9m' }]).expect(400);
      expect(res.body.code).toBe('UNKNOWN_SIZE');
    });
  });

  it('a variant saved before Step 1 (no keys at all) is shown with null', async () => {
    const { product, variant } = await made({ options: { size: 'M' } });
    await t
      .getModel('ProductVariant')
      .collection.updateOne(
        { _id: new Types.ObjectId(variant.id as string) },
        { $unset: { sizeKey: '', colorKey: '' } },
      );
    await t.http().get('/store/products').expect(200);
    const page = await t
      .http()
      .get(`/products/${product.id}`)
      .set(shop.admin())
      .expect(200);
    expect(page.body.data.variants[0]).toMatchObject({
      sizeKey: null,
      size: null,
      colorKey: null,
      color: null,
    });
  });

  it('a new name in the list shows everywhere at once, cached pages too', async () => {
    const { product } = await made({ colorKey: 'light-blue' });
    const read = async () =>
      (await t.http().get(`/store/products/${product.slug}`).expect(200)).body
        .data.variants[0];
    expect((await read()).color.nameAr).toBe('لبني');
    await t
      .http()
      .patch(`/attributes/${lists.color}/values/light-blue`)
      .set(shop.admin())
      .send({ name: 'Baby Blue', nameAr: 'بيبي بلو' })
      .expect(200);
    expect(await read()).toMatchObject({
      color: { name: 'Baby Blue', nameAr: 'بيبي بلو' },
      options: { color: 'Baby Blue' },
    });
  });

  it('the cart shows size and color; an order keeps their names as they were', async () => {
    const { variant } = await made({ sizeKey: '6-9m', colorKey: 'blue' });
    const s = await shop.shopper();
    await shop.addToCart(s.token, variant.id as string);
    const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
    expect(cart.body.data.items[0]).toMatchObject({ size: SIZE, color: BLUE });

    const placed = await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);
    await t
      .http()
      .patch(`/attributes/${lists.color}/values/blue`)
      .set(shop.admin())
      .send({ name: 'Ocean', nameAr: 'محيط' })
      .expect(200);
    const order = await t
      .http()
      .get(`/orders/${placed.body.data.orderNumber}`)
      .set(bearer(s.token))
      .expect(200);
    expect(order.body.data.items[0]).toMatchObject({
      options: { size: '6-9 months', color: 'Blue' },
      size: { key: '6-9m', name: '6-9 months', nameAr: '6-9 شهور' },
      color: { key: 'blue', name: 'Blue', nameAr: 'أزرق', hex: '#2F6FB7' },
    });
  });

  it('an order from before Step 1 has null for size and color', async () => {
    const { variantId } = await shop.product();
    const s = await shop.shopper();
    await shop.addToCart(s.token, variantId);
    const placed = await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);
    await t
      .getModel('Order')
      .collection.updateOne(
        { orderNumber: placed.body.data.orderNumber },
        { $unset: { 'items.0.size': '', 'items.0.color': '' } },
      );
    const order = await t
      .http()
      .get(`/orders/${placed.body.data.orderNumber}`)
      .set(bearer(s.token))
      .expect(200);
    expect(order.body.data.items[0]).toMatchObject({ size: null, color: null });
  });

  it('the lists cost no question to the database once they are in Redis', async () => {
    await made({ sizeKey: '6-9m', colorKey: 'blue' });
    await t.http().get('/store/products').expect(200);
    const { reads } = await countQueries(
      t.app.get<Connection>(getConnectionToken()),
      () => t.http().get('/store/products').expect(200),
    );
    expect(reads).toBe(3); // products, categories, variants: as before
  });
});
