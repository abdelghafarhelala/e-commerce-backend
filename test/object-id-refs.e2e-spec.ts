import { createTestApp, TestContext } from './utils/test-app';

/**
 * Found while building Phase 1: @nestjs/mongoose v12 only recognizes
 * `mongoose.Schema.Types.ObjectId`. With `type: Types.ObjectId` (the BSON
 * class) it silently built a `Mixed` path, so string ids were stored as
 * strings and queries by string id matched nothing.
 */
describe('ObjectId references (e2e)', () => {
  let t: TestContext;
  let token: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    token = await t.loginAsAdmin();
  });
  afterAll(() => t.close());

  const auth = () => ({ Authorization: `Bearer ${token}` });

  it.each([
    ['Product', 'category'],
    ['ProductVariant', 'product'],
    ['InventoryMovement', 'variant'],
    ['InventoryMovement', 'createdBy'],
    ['Category', 'parent'],
    ['Session', 'user'],
  ])('%s.%s is an ObjectId path (not Mixed)', (model, path) => {
    expect(t.getModel(model).schema.path(path).instance).toBe('ObjectId');
  });

  it('stores a category sent as a string as a real ObjectId', async () => {
    const categoryId = await t.createCategory(token);
    const res = await t
      .http()
      .post('/products')
      .set(auth())
      .send({ name: 'Typed ref', category: categoryId, price: 1000 })
      .expect(201);

    const raw = await t
      .getModel('Product')
      .collection.findOne({ slug: res.body.data.slug });
    expect(raw?.category?.constructor?.name).toBe('ObjectId');
  });

  it('can delete a variant when the product has more than one (string id query)', async () => {
    const categoryId = await t.createCategory(token);
    const res = await t
      .http()
      .post('/products')
      .set(auth())
      .send({
        name: 'Two variants',
        category: categoryId,
        variants: [
          { price: 1000, options: { size: 'S' } },
          { price: 1000, options: { size: 'M' } },
        ],
      })
      .expect(201);
    const productId = res.body.data.id as string;
    const variantId = res.body.data.variants[1].id as string;

    await t
      .http()
      .delete(`/products/${productId}/variants/${variantId}`)
      .set(auth())
      .expect(200);
  });
});
