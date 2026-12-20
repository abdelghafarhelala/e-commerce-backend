import { Types } from 'mongoose';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

const LINK = 'https://picsum.photos/id/1/600/600';

/**
 * Phase 7, Step 8: image LINKS are refused on every write. Every image must
 * go through the upload flow (checked, resized, EXIF removed). Old links
 * already in the database keep working on read (see product-images).
 */
describe('Old image links on write (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let category: string;

  beforeAll(async () => {
    t = await createTestApp({ role: 'api' });
    shop = shopHelpers(t);
  });
  beforeEach(async () => {
    await t.resetDb();
    await shop.init();
    category = (await t.getModel<any>('Category').findOne())._id.toString();
  });
  afterAll(() => t.close());

  const productBody = (extra: Record<string, unknown> = {}) => ({
    name: `P ${new Types.ObjectId().toString()}`,
    category,
    status: 'published',
    price: 10000,
    stock: 5,
    ...extra,
  });
  const expectRefused = (
    res: { body: { code: string; data: unknown } },
    fields: string[],
  ) => {
    expect(res.body.code).toBe('USE_IMAGE_IDS');
    expect(res.body.data).toEqual({ fields });
  };

  describe('products', () => {
    it.each([
      ['coverImage', { coverImage: LINK }, ['coverImage']],
      ['images', { images: [LINK] }, ['images']],
      ['an empty images list too', { images: [] }, ['images']],
      [
        'a variant inside the product',
        { price: undefined, variants: [{ price: 1000, images: [LINK] }] },
        ['variants.0.images'],
      ],
    ])(
      'create with %s → 400 USE_IMAGE_IDS, nothing saved',
      async (_, extra, fields) => {
        const before = await t.getModel('Product').countDocuments();
        const res = await t
          .http()
          .post('/products')
          .set(shop.admin())
          .send(productBody(extra))
          .expect(400);
        expectRefused(res, fields);
        await expect(t.getModel('Product').countDocuments()).resolves.toBe(
          before,
        );
      },
    );

    it('update with coverImage → 400; the product is unchanged', async () => {
      const { productId } = await shop.product();
      const res = await t
        .http()
        .patch(`/products/${productId}`)
        .set(shop.admin())
        .send({ name: 'Renamed', coverImage: LINK })
        .expect(400);
      expectRefused(res, ['coverImage']);
      const p = await t.getModel<any>('Product').findById(productId).lean();
      expect(p.name).not.toBe('Renamed');
    });
  });

  describe('variants', () => {
    it('add a variant with images → 400', async () => {
      const { productId } = await shop.product();
      const res = await t
        .http()
        .post(`/products/${productId}/variants`)
        .set(shop.admin())
        .send({ price: 1000, stock: 1, images: [LINK] })
        .expect(400);
      expectRefused(res, ['images']);
    });

    it('update a variant with images → 400', async () => {
      const { productId, variantId } = await shop.product();
      const res = await t
        .http()
        .patch(`/products/${productId}/variants/${variantId}`)
        .set(shop.admin())
        .send({ images: [LINK] })
        .expect(400);
      expectRefused(res, ['images']);
    });
  });

  describe('categories', () => {
    it('create with image → 400', async () => {
      const res = await t
        .http()
        .post('/categories')
        .set(shop.admin())
        .send({ name: 'With a link', image: LINK })
        .expect(400);
      expectRefused(res, ['image']);
    });

    it('update with image → 400', async () => {
      const res = await t
        .http()
        .patch(`/categories/${category}`)
        .set(shop.admin())
        .send({ image: LINK })
        .expect(400);
      expectRefused(res, ['image']);
    });
  });

  it('without the old fields, everything works as before', async () => {
    await t
      .http()
      .post('/products')
      .set(shop.admin())
      .send(productBody())
      .expect(201);
  });
});
