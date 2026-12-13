import { createTestApp, TestContext } from './utils/test-app';

/** Phase 2, Step 1: public, published-only reads for shoppers. */
describe('Storefront (e2e)', () => {
  let t: TestContext;
  let token: string;
  let categoryId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    token = await t.loginAsAdmin();
    categoryId = await t.createCategory(token);

    const create = (body: Record<string, unknown>) =>
      t
        .http()
        .post('/products')
        .set('Authorization', `Bearer ${token}`)
        .send({ category: categoryId, ...body })
        .expect(201);

    await create({
      name: 'Published Shirt',
      slug: 'published-shirt',
      status: 'published',
      variants: [
        { sku: 'SHIRT-S', price: 10000, stock: 3, options: { size: 'S' } },
        {
          sku: 'SHIRT-M',
          price: 10000,
          stock: 3,
          options: { size: 'M' },
          isActive: false,
        },
      ],
    });
    await create({
      name: 'Draft Shirt',
      slug: 'draft-shirt',
      status: 'draft',
      price: 5000,
    });
    await create({
      name: 'Archived Shirt',
      slug: 'archived-shirt',
      status: 'archived',
      price: 5000,
    });
  });
  afterAll(() => t.close());

  it('a guest (no token) can list products, and sees only published ones', async () => {
    const res = await t.http().get('/store/products').expect(200);
    const slugs = res.body.data.map((p: { slug: string }) => p.slug);
    expect(slugs).toEqual(['published-shirt']);
  });

  it('ignores a ?status= query (cannot ask for drafts)', async () => {
    const res = await t.http().get('/store/products?status=draft').expect(200);
    const slugs = res.body.data.map((p: { slug: string }) => p.slug);
    expect(slugs).toEqual(['published-shirt']);
  });

  it('shows only active variants, without admin-only fields', async () => {
    const res = await t
      .http()
      .get('/store/products/published-shirt')
      .expect(200);
    const variants = res.body.data.variants as Array<Record<string, unknown>>;

    expect(variants.map((v) => v.sku)).toEqual(['SHIRT-S']);
    expect(variants[0].inStock).toBe(true);
    expect(variants[0].effectivePrice).toBe(10000);
    for (const field of ['stock', 'lowStockThreshold', 'isActive']) {
      expect(variants[0]).not.toHaveProperty(field);
    }
  });

  it('returns 404 for a draft or archived product slug', async () => {
    await t.http().get('/store/products/draft-shirt').expect(404);
    await t.http().get('/store/products/archived-shirt').expect(404);
    await t.http().get('/store/products/does-not-exist').expect(404);
  });

  it('a guest can read the category tree', async () => {
    const res = await t.http().get('/store/categories/tree').expect(200);
    expect(res.body.data).toHaveLength(1);
  });

  it('the admin list still requires a JWT', async () => {
    await t.http().get('/products').expect(401);
  });
});
