import { getConnectionToken } from '@nestjs/mongoose';
import Redis from 'ioredis';
import { Connection } from 'mongoose';
import { CACHE_REDIS } from '../src/cache/cache.constants';
import { countQueries } from './utils/query-plans';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * Phase 6, Step 8: popular public answers kept in Redis ("cache-aside").
 *
 * Read: look in Redis -> found? answer. Not found? build from MongoDB,
 * save in Redis, answer. Write: save in MongoDB, THEN delete the note.
 */
describe('Cache (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb(); // also empties the cache
    shop = shopHelpers(t);
    await shop.init();
  });
  afterAll(() => t.close());

  const connection = () => t.app.get<Connection>(getConnectionToken());
  const count = (fn: () => Promise<unknown>) => countQueries(connection(), fn);
  const tree = () => t.http().get('/store/categories/tree').expect(200);
  const names = (res: { body: { data: { name: string }[] } }) =>
    res.body.data.map((c) => c.name);

  async function publishedProduct(stock = 5) {
    const p = await shop.product({ price: 10000, stock });
    const res = await t
      .http()
      .get(`/products/${p.productId}`)
      .set(shop.admin())
      .expect(200);
    return { ...p, slug: res.body.data.slug as string };
  }

  describe('category tree', () => {
    it('the second request asks MongoDB zero questions', async () => {
      await tree(); // builds the note
      const second = await count(() => tree());
      expect(second.reads).toBe(0);
    });

    it('after renaming a category, the next request shows the new name', async () => {
      const before = await tree();
      const id = before.body.data[0].id as string;
      await t
        .http()
        .patch(`/categories/${id}`)
        .set(shop.admin())
        .send({ name: 'Renamed' })
        .expect(200);
      expect(names(await tree())).toContain('Renamed');
    });

    it('a new category shows up at once', async () => {
      await tree();
      await t
        .http()
        .post('/categories')
        .set(shop.admin())
        .send({ name: 'Brand New' })
        .expect(201);
      expect(names(await tree())).toContain('Brand New');
    });

    it('50 requests at once on an empty cache: MongoDB is asked only once', async () => {
      const result = await count(() =>
        Promise.all(Array.from({ length: 50 }, () => tree())),
      );
      expect(result.byCollection.categories).toBe(1);
    });

    it('every note has an expiry (TTL) of about 10 minutes', async () => {
      await tree();
      const redis = t.app.get<Redis>(CACHE_REDIS);
      // Only our own: other test files run at the same time, on the same Redis.
      const keys = await redis.keys(
        `${process.env.QUEUE_PREFIX}:cache:categories:tree`,
      );
      expect(keys).toHaveLength(1);
      const ttl = await redis.ttl(keys[0]);
      expect(ttl).toBeGreaterThan(500);
      expect(ttl).toBeLessThanOrEqual(660);
    });
  });

  describe('product page', () => {
    const page = (slug: string) =>
      t.http().get(`/store/products/${encodeURIComponent(slug)}`);

    it('the second request asks MongoDB zero questions', async () => {
      const p = await publishedProduct();
      await page(p.slug).expect(200);
      const second = await count(() => page(p.slug).expect(200));
      expect(second.reads).toBe(0);
    });

    it('a price change shows at once', async () => {
      const p = await publishedProduct();
      await page(p.slug).expect(200);
      await t
        .http()
        .patch(`/products/${p.productId}/variants/${p.variantId}`)
        .set(shop.admin())
        .send({ price: 12345 })
        .expect(200);
      const res = await page(p.slug).expect(200);
      expect(res.body.data.variants[0].price).toBe(12345);
    });

    it('selling the last unit shows "out of stock" at once', async () => {
      const p = await publishedProduct(1);
      await page(p.slug).expect(200);
      const s = await shop.shopper();
      await shop.addToCart(s.token, p.variantId, 1);
      await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: await shop.shownTotal(s.token),
        })
        .expect(201);
      const res = await page(p.slug).expect(200);
      expect(res.body.data.variants[0].inStock).toBe(false);
    });

    it('unpublishing removes the page at once (404)', async () => {
      const p = await publishedProduct();
      await page(p.slug).expect(200);
      await t
        .http()
        .patch(`/products/${p.productId}`)
        .set(shop.admin())
        .send({ status: 'draft' })
        .expect(200);
      await page(p.slug).expect(404);
    });

    it('a new slug works and the old one is gone', async () => {
      const p = await publishedProduct();
      await page(p.slug).expect(200);
      await t
        .http()
        .patch(`/products/${p.productId}`)
        .set(shop.admin())
        .send({ slug: 'a-brand-new-slug' })
        .expect(200);
      await page(p.slug).expect(404);
      await page('a-brand-new-slug').expect(200);
    });

    it("renaming the product's category shows on the product page", async () => {
      const p = await publishedProduct();
      const before = await page(p.slug).expect(200);
      const categoryId = before.body.data.category.id as string;
      await t
        .http()
        .patch(`/categories/${categoryId}`)
        .set(shop.admin())
        .send({ name: 'New Category Name' })
        .expect(200);
      const after = await page(p.slug).expect(200);
      expect(after.body.data.category.name).toBe('New Category Name');
    });
  });

  it('personal answers are never cached: two shoppers see their own cart', async () => {
    const p = await publishedProduct();
    const a = await shop.shopper();
    const b = await shop.shopper();
    await shop.addToCart(a.token, p.variantId, 1);
    const cartA = await t.http().get('/cart').set(bearer(a.token)).expect(200);
    const cartB = await t.http().get('/cart').set(bearer(b.token)).expect(200);
    expect(cartA.body.data.items).toHaveLength(1);
    expect(cartB.body.data?.items ?? []).toHaveLength(0);
    const redis = t.app.get<Redis>(CACHE_REDIS);
    expect(
      await redis.keys(`${process.env.QUEUE_PREFIX}:cache:*cart*`),
    ).toEqual([]);
  });
});

/** Redis down must not mean app down: skip the cache, ask MongoDB. */
describe('Cache with Redis down (e2e)', () => {
  let t: TestContext;
  let dead: Redis;

  beforeAll(async () => {
    // Nothing listens on this port: every cache command fails at once.
    dead = new Redis('redis://127.0.0.1:6399', {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    t = await createTestApp({
      override: (builder) =>
        builder.overrideProvider(CACHE_REDIS).useValue(dead),
    });
    await t.resetDb();
  });
  afterAll(async () => {
    await t.close();
    dead.disconnect();
  });

  it('the tree and a product page still answer', async () => {
    const shop = shopHelpers(t);
    await shop.init();
    const p = await shop.product();
    const product = await t
      .http()
      .get(`/products/${p.productId}`)
      .set(shop.admin())
      .expect(200);

    await t.http().get('/store/categories/tree').expect(200);
    await t.http().get('/store/categories/tree').expect(200);
    await t
      .http()
      .get(`/store/products/${product.body.data.slug as string}`)
      .expect(200);
  });
});
