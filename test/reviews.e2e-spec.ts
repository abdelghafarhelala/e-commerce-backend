import { Types } from 'mongoose';
import { ReviewsService } from '../src/reviews/reviews.service';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** Phase 9, Step 2: reviews by buyers, and a copied average that stays right. */
describe('Reviews and ratings (e2e)', () => {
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

  type Shopper = Awaited<ReturnType<typeof shop.shopper>>;

  async function newProduct() {
    const p = await shop.product({ price: 20000, stock: 1000 });
    const doc = await t
      .getModel<{ slug: string }>('Product')
      .findById(p.productId)
      .lean();
    return { ...p, slug: doc!.slug };
  }

  /** A shopper who ordered the product; the order is set to `status`. */
  async function buyer(
    product: { variantId: string },
    status = 'delivered',
  ): Promise<Shopper> {
    const s = await shop.shopper();
    await shop.addToCart(s.token, product.variantId, 1);
    const placed = await shop
      .checkout(s.token, { addressId: s.addressId, expectedTotal: 25000 })
      .expect(201);
    await t
      .getModel('Order')
      .updateOne({ orderNumber: placed.body.data.orderNumber }, { status });
    return s;
  }

  const review = (token: string, productId: string, body: object) =>
    t
      .http()
      .post(`/products/${productId}/reviews`)
      .set(bearer(token))
      .send(body);

  async function ratingOf(productId: string) {
    return t
      .getModel<{ ratingSum: number; ratingCount: number }>('Product')
      .findById(productId, { ratingSum: 1, ratingCount: 1 })
      .lean();
  }

  describe('who can review', () => {
    it('someone who never bought it: 403 NOT_A_BUYER', async () => {
      const p = await newProduct();
      const s = await shop.shopper();
      const res = await review(s.token, p.productId, { rating: 5 }).expect(403);
      expect(res.body.code).toBe('NOT_A_BUYER');
    });

    it('bought, but not delivered yet: 403', async () => {
      const p = await newProduct();
      const s = await buyer(p, 'shipped');
      await review(s.token, p.productId, { rating: 5 }).expect(403);
    });

    it('delivered: 201, with the name shown, and one review per product (409)', async () => {
      const p = await newProduct();
      const s = await buyer(p);
      const res = await review(s.token, p.productId, {
        rating: 4,
        title: 'Good mug',
        body: 'Keeps tea hot.',
      }).expect(201);
      expect(res.body.data).toMatchObject({
        rating: 4,
        title: 'Good mug',
        authorName: 'Test Shopper',
      });
      const again = await review(s.token, p.productId, { rating: 5 }).expect(
        409,
      );
      expect(again.body.code).toBe('ALREADY_REVIEWED');
    });

    it('checks the body: rating 1 to 5, whole numbers', async () => {
      const p = await newProduct();
      const s = await buyer(p);
      for (const rating of [0, 6, 2.5, '5', null]) {
        await review(s.token, p.productId, { rating }).expect(400);
      }
      await review(s.token, p.productId, {
        rating: 5,
        title: 'x'.repeat(101),
      }).expect(400);
    });

    it('an unknown product: 404', async () => {
      const s = await shop.shopper();
      await review(s.token, new Types.ObjectId().toString(), {
        rating: 5,
      }).expect(404);
    });
  });

  describe('the copied average', () => {
    it('new, edit, hide, unhide and delete keep ratingSum and ratingCount right', async () => {
      const p = await newProduct();
      const a = await buyer(p);
      const b = await buyer(p);
      const ra = await review(a.token, p.productId, { rating: 5 }).expect(201);
      await review(b.token, p.productId, { rating: 3 }).expect(201);
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingSum: 8,
        ratingCount: 2,
      });

      const id = ra.body.data.id as string;
      await t
        .http()
        .patch(`/reviews/${id}`)
        .set(bearer(a.token))
        .send({ rating: 2 })
        .expect(200);
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingSum: 5,
        ratingCount: 2,
      });

      await t
        .http()
        .post(`/admin/reviews/${id}/hide`)
        .set(shop.admin())
        .expect(200);
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingSum: 3,
        ratingCount: 1,
      });
      // Hiding twice changes nothing more.
      await t
        .http()
        .post(`/admin/reviews/${id}/hide`)
        .set(shop.admin())
        .expect(200);
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingSum: 3,
        ratingCount: 1,
      });
      // Editing a hidden review doesn't touch the average.
      await t
        .http()
        .patch(`/reviews/${id}`)
        .set(bearer(a.token))
        .send({ rating: 4 })
        .expect(200);
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingSum: 3,
        ratingCount: 1,
      });

      await t
        .http()
        .post(`/admin/reviews/${id}/unhide`)
        .set(shop.admin())
        .expect(200);
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingSum: 7,
        ratingCount: 2,
      });

      await t.http().delete(`/reviews/${id}`).set(bearer(a.token)).expect(200);
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingSum: 3,
        ratingCount: 1,
      });
    });

    it('the shop shows ratingAverage (1 decimal) and ratingCount, on the page and in lists', async () => {
      const p = await newProduct();
      for (const rating of [5, 4, 4]) {
        const s = await buyer(p);
        await review(s.token, p.productId, { rating }).expect(201);
      }
      const page = await t.http().get(`/store/products/${p.slug}`).expect(200);
      expect(page.body.data).toMatchObject({
        ratingAverage: 4.3,
        ratingCount: 3,
      });
      expect(page.body.data.ratingSum).toBeUndefined();

      const list = await t.http().get('/store/products').expect(200);
      const item = (list.body.data as { id: string }[]).find(
        (x) => x.id === p.productId,
      );
      expect(item).toMatchObject({ ratingAverage: 4.3, ratingCount: 3 });
    });

    it('a product with no reviews: ratingAverage null, ratingCount 0', async () => {
      const p = await newProduct();
      const page = await t.http().get(`/store/products/${p.slug}`).expect(200);
      expect(page.body.data).toMatchObject({
        ratingAverage: null,
        ratingCount: 0,
      });
    });

    it('the cached product page shows the new rating at once', async () => {
      const p = await newProduct();
      await t.http().get(`/store/products/${p.slug}`).expect(200); // now cached
      const s = await buyer(p);
      await review(s.token, p.productId, { rating: 5 }).expect(201);
      const page = await t.http().get(`/store/products/${p.slug}`).expect(200);
      expect(page.body.data.ratingCount).toBe(1);
    });

    it('20 buyers review at the same moment: ratingCount is exactly 20 and the sum matches', async () => {
      const p = await newProduct();
      const buyers: Shopper[] = [];
      for (let i = 0; i < 20; i++) buyers.push(await buyer(p));
      const ratings = buyers.map((_, i) => (i % 5) + 1);

      const results = await Promise.all(
        buyers.map((s, i) =>
          review(s.token, p.productId, { rating: ratings[i] }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(buyers.map(() => 201));
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingCount: 20,
        ratingSum: ratings.reduce((a, b) => a + b, 0),
      });
    });

    it('the nightly repair fixes a broken copy, and finds nothing when all is right', async () => {
      const p = await newProduct();
      const s = await buyer(p);
      await review(s.token, p.productId, { rating: 4 }).expect(201);
      const repair = () => t.app.get(ReviewsService).repairRatings();

      expect(await repair()).toMatchObject({ fixed: 0 });

      // Someone "fixes" the database by hand, wrongly.
      await t
        .getModel('Product')
        .updateOne(
          { _id: new Types.ObjectId(p.productId) },
          { ratingSum: 99, ratingCount: 7 },
        );
      // A product with a copy but no reviews at all.
      const lonely = await newProduct();
      await t
        .getModel('Product')
        .updateOne(
          { _id: new Types.ObjectId(lonely.productId) },
          { ratingSum: 5, ratingCount: 1 },
        );

      expect(await repair()).toMatchObject({ fixed: 2 });
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingSum: 4,
        ratingCount: 1,
      });
      expect(await ratingOf(lonely.productId)).toMatchObject({
        ratingSum: 0,
        ratingCount: 0,
      });
      expect(await repair()).toMatchObject({ fixed: 0 });
    });
  });

  describe('owners and admins', () => {
    it("someone else's review: PATCH and DELETE are 404 (we don't say it exists)", async () => {
      const p = await newProduct();
      const a = await buyer(p);
      const other = await shop.shopper();
      const r = await review(a.token, p.productId, { rating: 5 }).expect(201);
      const id = r.body.data.id as string;
      await t
        .http()
        .patch(`/reviews/${id}`)
        .set(bearer(other.token))
        .send({ rating: 1 })
        .expect(404);
      await t
        .http()
        .delete(`/reviews/${id}`)
        .set(bearer(other.token))
        .expect(404);
      expect(await ratingOf(p.productId)).toMatchObject({
        ratingSum: 5,
        ratingCount: 1,
      });
    });

    it('GET /users/me/reviews lists my reviews', async () => {
      const p1 = await newProduct();
      const p2 = await newProduct();
      const s = await buyer(p1);
      await shop.addToCart(s.token, p2.variantId, 1);
      const o = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 25000 })
        .expect(201);
      await t
        .getModel('Order')
        .updateOne(
          { orderNumber: o.body.data.orderNumber },
          { status: 'delivered' },
        );
      await review(s.token, p1.productId, { rating: 5 }).expect(201);
      await review(s.token, p2.productId, { rating: 2 }).expect(201);

      const mine = await t
        .http()
        .get('/users/me/reviews')
        .set(bearer(s.token))
        .expect(200);
      expect(
        (mine.body.data as { rating: number }[]).map((r) => r.rating),
      ).toEqual([2, 5]);
    });

    it('hide and unhide are in the audit log; shoppers get 403', async () => {
      const p = await newProduct();
      const s = await buyer(p);
      const r = await review(s.token, p.productId, { rating: 1 }).expect(201);
      const id = r.body.data.id as string;
      await t
        .http()
        .post(`/admin/reviews/${id}/hide`)
        .set(bearer(s.token))
        .expect(403);
      await t
        .http()
        .post(`/admin/reviews/${id}/hide`)
        .set(shop.admin())
        .expect(200);
      await t
        .http()
        .post(`/admin/reviews/${id}/unhide`)
        .set(shop.admin())
        .expect(200);
      const lines = await t
        .getModel<{ action: string }>('AuditLog')
        .find({ 'target.kind': 'review' })
        .sort({ createdAt: 1 })
        .lean();
      expect(lines.map((l) => l.action)).toEqual([
        'review.hide',
        'review.unhide',
      ]);
    });
  });

  describe('GET /store/products/:slug/reviews (public)', () => {
    it('newest first, cursor pages, ?rating=, hidden reviews never shown', async () => {
      const p = await newProduct();
      const ids: string[] = [];
      for (const rating of [5, 4, 5, 1]) {
        const s = await buyer(p);
        const r = await review(s.token, p.productId, { rating }).expect(201);
        ids.push(r.body.data.id as string);
      }
      await t
        .http()
        .post(`/admin/reviews/${ids[3]}/hide`)
        .set(shop.admin())
        .expect(200);

      const first = await t
        .http()
        .get(`/store/products/${p.slug}/reviews?limit=2`)
        .expect(200);
      expect((first.body.data as { id: string }[]).map((r) => r.id)).toEqual([
        ids[2],
        ids[1],
      ]);
      expect(first.body.hasMore).toBe(true);
      const second = await t
        .http()
        .get(
          `/store/products/${p.slug}/reviews?limit=2&after=${first.body.nextCursor}`,
        )
        .expect(200);
      expect((second.body.data as { id: string }[]).map((r) => r.id)).toEqual([
        ids[0],
      ]);
      expect(second.body.hasMore).toBe(false);

      const fives = await t
        .http()
        .get(`/store/products/${p.slug}/reviews?rating=5`)
        .expect(200);
      expect(fives.body.data).toHaveLength(2);
      // No internal fields for the public.
      expect(fives.body.data[0].user).toBeUndefined();
      expect(fives.body.data[0].hiddenAt).toBeUndefined();
    });

    it('unknown product: 404; ?limit above 100: 400', async () => {
      await t.http().get('/store/products/nope/reviews').expect(404);
      const p = await newProduct();
      await t
        .http()
        .get(`/store/products/${p.slug}/reviews?limit=101`)
        .expect(400);
    });
  });
});
