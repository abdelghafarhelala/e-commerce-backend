import { Types } from 'mongoose';
import { shopHelpers } from './utils/shop';
import { imageUrls, readyUpload } from './utils/storage';
import { bearer } from './utils/users';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Phase 7, Step 5: products, variants and categories take upload ids.
 * Checked in the same transaction as the save; one image, one owner.
 */
describe('Attaching images (e2e)', () => {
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

  const ready = (opts?: Parameters<typeof readyUpload>[1]) =>
    readyUpload(t.getModel, opts);
  const uploadOf = (id: string) =>
    t.getModel<any>('Upload').findById(id).lean();
  const owner = (kind: string, id: string) => ({
    kind,
    id: new Types.ObjectId(id),
  });

  const createProduct = (body: Record<string, unknown>) =>
    t
      .http()
      .post('/products')
      .set(shop.admin())
      .send({
        name: `P ${new Types.ObjectId().toString()}`,
        category,
        status: 'published',
        price: 10000,
        stock: 5,
        ...body,
      });
  const updateProduct = (id: string, body: Record<string, unknown>) =>
    t.http().patch(`/products/${id}`).set(shop.admin()).send(body);

  const createCategory = (body: Record<string, unknown>) =>
    t
      .http()
      .post('/categories')
      .set(shop.admin())
      .send({ name: `C ${new Types.ObjectId().toString()}`, ...body });

  const imageSetItem = (id: string, width = 1200, height = 1600) => ({
    ...imageUrls(id),
    width,
    height,
  });

  describe('products', () => {
    it('create with imageIds: the first is the cover; URLs + imageSet; the uploads are claimed', async () => {
      const a = await ready();
      const b = await ready({ width: 800, height: 600 });
      const res = await createProduct({ imageIds: [a, b] }).expect(201);
      const p = res.body.data;

      expect(p.imageIds).toEqual([a, b]);
      // Old app versions read these two, unchanged in meaning:
      expect(p.coverImage).toBe(imageUrls(a).medium);
      expect(p.images).toEqual([imageUrls(b).medium]);
      // New app versions read every size:
      expect(p.imageSet).toEqual([
        { ...imageSetItem(a), colorKey: null }, // no color: photo-colors tests
        { ...imageSetItem(b, 800, 600), colorKey: null },
      ]);

      expect((await uploadOf(a)).attachedTo).toEqual(owner('product', p.id));
      expect((await uploadOf(b)).attachedTo).toEqual(owner('product', p.id));
    });

    it.each(['pending', 'processing', 'rejected', 'expired'])(
      'a %s upload → 400 IMAGE_NOT_READY, and nothing is created',
      async (status) => {
        const good = await ready();
        const bad = await ready({ status });
        const res = await createProduct({ imageIds: [good, bad] }).expect(400);
        expect(res.body.code).toBe('IMAGE_NOT_READY');
        expect(res.body.data).toEqual({ imageIds: [bad] });
        await expect(t.getModel('Product').countDocuments()).resolves.toBe(0);
        // All or nothing: the good one was not claimed either.
        expect((await uploadOf(good)).attachedTo).toBeNull();
      },
    );

    it('an unknown id → 400 IMAGE_NOT_READY', async () => {
      const unknown = new Types.ObjectId().toString();
      const res = await createProduct({ imageIds: [unknown] }).expect(400);
      expect(res.body.code).toBe('IMAGE_NOT_READY');
    });

    it('a category image on a product → 400 IMAGE_WRONG_PURPOSE', async () => {
      const id = await ready({ purpose: 'category-image' });
      const res = await createProduct({ imageIds: [id] }).expect(400);
      expect(res.body.code).toBe('IMAGE_WRONG_PURPOSE');
    });

    it("another product's image → 409 IMAGE_IN_USE, and the product is not created", async () => {
      const id = await ready();
      await createProduct({ imageIds: [id] }).expect(201);
      const res = await createProduct({ imageIds: [id] }).expect(409);
      expect(res.body.code).toBe('IMAGE_IN_USE');
      await expect(t.getModel('Product').countDocuments()).resolves.toBe(1);
    });

    it('two products claiming the same image at the same moment: one wins', async () => {
      const id = await ready();
      const results = await Promise.all([
        createProduct({ imageIds: [id] }),
        createProduct({ imageIds: [id] }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      await expect(t.getModel('Product').countDocuments()).resolves.toBe(1);
    });

    it('the same id twice in one list → 400', async () => {
      const id = await ready();
      await createProduct({ imageIds: [id, id] }).expect(400);
    });

    it('update: new list replaces the old one; removed images are freed', async () => {
      const [a, b, c] = [await ready(), await ready(), await ready()];
      const { id } = (await createProduct({ imageIds: [a, b] }).expect(201))
        .body.data;

      const res = await updateProduct(id, { imageIds: [b, c] }).expect(200);
      expect(res.body.data.coverImage).toBe(imageUrls(b).medium);
      expect(res.body.data.images).toEqual([imageUrls(c).medium]);
      expect((await uploadOf(a)).attachedTo).toBeNull(); // freed
      expect((await uploadOf(c)).attachedTo).toEqual(owner('product', id));

      // Sending its own images again is fine (same owner).
      await updateProduct(id, { imageIds: [c, b] }).expect(200);
    });

    it('update with [] removes every image; without imageIds nothing changes', async () => {
      const a = await ready();
      const { id } = (await createProduct({ imageIds: [a] }).expect(201)).body
        .data;

      const renamed = await updateProduct(id, { name: 'New name' }).expect(200);
      expect(renamed.body.data.coverImage).toBe(imageUrls(a).medium);

      const cleared = await updateProduct(id, { imageIds: [] }).expect(200);
      expect(cleared.body.data).toMatchObject({
        imageIds: [],
        images: [],
        imageSet: [],
      });
      expect(cleared.body.data.coverImage ?? null).toBeNull();
      expect((await uploadOf(a)).attachedTo).toBeNull();
    });

    it('a failed update changes nothing (same transaction)', async () => {
      const [a, b] = [await ready(), await ready()];
      const { id } = (await createProduct({ imageIds: [a] }).expect(201)).body
        .data;
      const used = await ready();
      await createProduct({ imageIds: [used] }).expect(201);

      await updateProduct(id, { imageIds: [b, used] }).expect(409);
      expect((await uploadOf(a)).attachedTo).toEqual(owner('product', id));
      expect((await uploadOf(b)).attachedTo).toBeNull();
    });

    it("deleting a draft product frees its images (and its variants')", async () => {
      const [a, v] = [await ready(), await ready()];
      const res = await createProduct({
        status: 'draft',
        stock: 0,
        imageIds: [a],
      }).expect(201);
      const productId = res.body.data.id;
      await t
        .http()
        .post(`/products/${productId}/variants`)
        .set(shop.admin())
        .send({ price: 5000, options: { size: 'L' }, imageIds: [v] })
        .expect(201);

      await t
        .http()
        .delete(`/products/${productId}`)
        .set(shop.admin())
        .expect(200);
      expect((await uploadOf(a)).attachedTo).toBeNull();
      expect((await uploadOf(v)).attachedTo).toBeNull();
    });
  });

  describe('variants', () => {
    it('create (inside the product), add, update and delete', async () => {
      const [v1, v2, v3] = [await ready(), await ready(), await ready()];
      const created = await createProduct({
        price: undefined,
        stock: undefined,
        variants: [
          { price: 1000, options: { size: 'S' }, imageIds: [v1] },
          { price: 1000, options: { size: 'M' } },
        ],
      }).expect(201);
      const productId = created.body.data.id;
      const [small, medium] = created.body.data.variants;
      expect(small.images).toEqual([imageUrls(v1).medium]);
      expect(small.imageSet).toEqual([imageSetItem(v1)]);
      expect((await uploadOf(v1)).attachedTo).toEqual(
        owner('variant', small.id),
      );

      // Update: v1 → v2. v1 is freed.
      const updated = await t
        .http()
        .patch(`/products/${productId}/variants/${small.id}`)
        .set(shop.admin())
        .send({ imageIds: [v2] })
        .expect(200);
      expect(updated.body.data.images).toEqual([imageUrls(v2).medium]);
      expect((await uploadOf(v1)).attachedTo).toBeNull();

      // Another variant can't take v2 (one image, one owner).
      const res = await t
        .http()
        .patch(`/products/${productId}/variants/${medium.id}`)
        .set(shop.admin())
        .send({ imageIds: [v2] })
        .expect(409);
      expect(res.body.code).toBe('IMAGE_IN_USE');

      // Added variant with an image; then deleting a variant frees its image.
      await t
        .http()
        .post(`/products/${productId}/variants`)
        .set(shop.admin())
        .send({ price: 1000, options: { size: 'L' }, imageIds: [v3] })
        .expect(201);
      await t
        .http()
        .delete(`/products/${productId}/variants/${small.id}`)
        .set(shop.admin())
        .expect(200);
      expect((await uploadOf(v2)).attachedTo).toBeNull();
    });
  });

  describe('categories', () => {
    it('imageId → image (medium URL) + imageSet; product images are refused', async () => {
      const id = await ready({ purpose: 'category-image' });
      const res = await createCategory({ imageId: id }).expect(201);
      expect(res.body.data).toMatchObject({
        imageId: id,
        image: imageUrls(id).medium,
        imageSet: imageSetItem(id),
      });
      expect((await uploadOf(id)).attachedTo).toEqual(
        owner('category', res.body.data.id),
      );

      const productImage = await ready();
      const wrong = await createCategory({ imageId: productImage }).expect(400);
      expect(wrong.body.code).toBe('IMAGE_WRONG_PURPOSE');
    });

    it('imageId: null removes it; deleting the category frees it', async () => {
      const [a, b] = [
        await ready({ purpose: 'category-image' }),
        await ready({ purpose: 'category-image' }),
      ];
      const { id } = (await createCategory({ imageId: a }).expect(201)).body
        .data;

      const cleared = await t
        .http()
        .patch(`/categories/${id}`)
        .set(shop.admin())
        .send({ imageId: null })
        .expect(200);
      expect(cleared.body.data).toMatchObject({
        imageId: null,
        imageSet: null,
      });
      expect(cleared.body.data.image ?? null).toBeNull();
      expect((await uploadOf(a)).attachedTo).toBeNull();

      await t
        .http()
        .patch(`/categories/${id}`)
        .set(shop.admin())
        .send({ imageId: b })
        .expect(200);
      await t.http().delete(`/categories/${id}`).set(shop.admin()).expect(200);
      expect((await uploadOf(b)).attachedTo).toBeNull();
    });
  });

  /**
   * The sample data shows one picture on many products, and only one of them
   * owns it. Found online: such a product refused every new photo.
   */
  describe('a picture that several already show (the sample data)', () => {
    /** Writes it past the rules, as the seed does. */
    const showToo = (model: string, id: string, image: string) =>
      t
        .getModel<any>(model)
        .updateOne(
          { _id: id },
          { imageIds: [new Types.ObjectId(image)], imageId: image },
        );

    it('a product keeps it, takes a new photo, and the owner stays the owner', async () => {
      const [shared, photo] = [await ready(), await ready()];
      const first = await createProduct({ imageIds: [shared] }).expect(201);
      const { id } = (await createProduct({}).expect(201)).body.data;
      await showToo('Product', id, shared);

      const res = await updateProduct(id, { imageIds: [shared, photo] });
      expect(res.status).toBe(200);
      expect(res.body.data.imageIds).toEqual([shared, photo]);
      expect((await uploadOf(photo)).attachedTo).toEqual(owner('product', id));
      expect((await uploadOf(shared)).attachedTo).toEqual(
        owner('product', first.body.data.id),
      );

      // Taken off: it still belongs to the other product...
      await updateProduct(id, { imageIds: [photo] }).expect(200);
      expect((await uploadOf(shared)).attachedTo).toEqual(
        owner('product', first.body.data.id),
      );
      // ...so it can't come back: that would be a new use.
      const again = await updateProduct(id, { imageIds: [photo, shared] });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('IMAGE_IN_USE');
    });

    it('a size keeps it too', async () => {
      const [shared, photo] = [await ready(), await ready()];
      await createProduct({ imageIds: [shared] }).expect(201);
      const product = (await createProduct({}).expect(201)).body.data;
      const variant = product.variants[0].id as string;
      await showToo('ProductVariant', variant, shared);
      const res = await t
        .http()
        .patch(`/products/${product.id}/variants/${variant}`)
        .set(shop.admin())
        .send({ imageIds: [shared, photo] });
      expect(res.status).toBe(200);
    });

    it('a category keeps it too', async () => {
      const shared = await ready({ purpose: 'category-image' });
      await createCategory({ imageId: shared }).expect(201);
      const { id } = (await createCategory({}).expect(201)).body.data;
      await showToo('Category', id, shared);
      const res = await t
        .http()
        .patch(`/categories/${id}`)
        .set(shop.admin())
        .send({ imageId: shared });
      expect(res.status).toBe(200);
    });
  });

  describe('what the shopper app receives', () => {
    it('the storefront product page has the URLs and imageSet', async () => {
      const [a, v] = [await ready(), await ready()];
      const created = await createProduct({
        price: undefined,
        stock: undefined,
        imageIds: [a],
        variants: [{ price: 1000, stock: 3, imageIds: [v] }],
      }).expect(201);
      const res = await t
        .http()
        .get(`/store/products/${created.body.data.slug}`)
        .expect(200);
      expect(res.body.data).toMatchObject({
        coverImage: imageUrls(a).medium,
        images: [],
        imageSet: [imageSetItem(a)],
      });
      expect(res.body.data.variants[0].imageSet).toEqual([imageSetItem(v)]);
    });

    it('the cart and a new order show the SMALL image (variant first, else the product)', async () => {
      const [a, v] = [await ready(), await ready()];
      const created = await createProduct({
        price: undefined,
        stock: undefined,
        imageIds: [a],
        variants: [
          { price: 1000, stock: 3, options: { c: 'red' }, imageIds: [v] },
          { price: 1000, stock: 3, options: { c: 'blue' } },
        ],
      }).expect(201);
      const [red, blue] = created.body.data.variants;

      const s = await shop.shopper();
      await shop.addToCart(s.token, red.id);
      await shop.addToCart(s.token, blue.id);
      const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
      const lineOf = (items: any[], id: string) =>
        items.find((i) => (i.variantId ?? i.variant) === id);
      expect(lineOf(cart.body.data.items, red.id).image).toBe(
        imageUrls(v).small,
      );
      expect(lineOf(cart.body.data.items, blue.id).image).toBe(
        imageUrls(a).small,
      );

      const order = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: await shop.shownTotal(s.token),
        })
        .expect(201);
      expect(lineOf(order.body.data.items, red.id)).toMatchObject({
        image: imageUrls(v).small,
        imageId: v,
      });
      expect(lineOf(order.body.data.items, blue.id)).toMatchObject({
        image: imageUrls(a).small,
        imageId: a,
      });
    });

    it('an old product with typed URLs still works: no imageSet, old URL in the cart', async () => {
      // Written the old way, straight to the database (Step 8 refuses URLs).
      const { productId, variantId } = await shop.product();
      await t
        .getModel('Product')
        .updateOne(
          { _id: productId },
          { coverImage: 'https://picsum.photos/id/1/600/600' },
        );
      const page = await t
        .http()
        .get(`/products/${productId}`)
        .set(shop.admin())
        .expect(200);
      expect(page.body.data).toMatchObject({
        coverImage: 'https://picsum.photos/id/1/600/600',
        imageSet: [],
        imageIds: [],
      });

      const s = await shop.shopper();
      await shop.addToCart(s.token, variantId);
      const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
      expect(cart.body.data.items[0].image).toBe(
        'https://picsum.photos/id/1/600/600',
      );
    });
  });
});
