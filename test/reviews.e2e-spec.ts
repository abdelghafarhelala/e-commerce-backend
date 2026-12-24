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

  describe('how it fits (website, Step 14)', () => {
    /** As if she bought these sizes of the product. */
    async function bought(s: Shopper, ...keys: (string | null)[]) {
      const orders = t.getModel<{ items: Record<string, unknown>[] }>('Order');
      const order = await orders.findOne({ user: s.userId }).lean();
      const variants = keys.map(() => new Types.ObjectId());
      await orders.updateOne(
        { _id: order!._id },
        {
          $set: {
            items: keys.map((key, i) => ({
              ...order!.items[0],
              variant: variants[i],
              size: key && { key, name: `Size ${key}`, nameAr: `مقاس ${key}` },
            })),
          },
        },
      );
      return variants.map(String);
    }
    const listed = async (slug: string) =>
      (await t.http().get(`/store/products/${slug}/reviews`).expect(200)).body
        .data as Record<string, unknown>[];

    it('the fit, the height and the size she bought are on the review', async () => {
      const p = await newProduct();
      const s = await buyer(p);
      const [, second] = await bought(s, '6-9m', '9-12m');
      const res = await review(s.token, p.productId, {
        rating: 5,
        fit: 'small',
        heightCm: 71,
        variantId: second,
      }).expect(201);
      const size = { key: '9-12m', name: 'Size 9-12m', nameAr: 'مقاس 9-12m' };
      expect(res.body.data).toMatchObject({ fit: 'small', heightCm: 71, size });
      expect((await listed(p.slug))[0]).toMatchObject({
        fit: 'small',
        heightCm: 71,
        size,
      });

      // She can take the height back.
      const changed = await t
        .http()
        .patch(`/reviews/${res.body.data.id}`)
        .set(bearer(s.token))
        .send({ fit: 'as_expected', heightCm: null })
        .expect(200);
      expect(changed.body.data).toMatchObject({
        fit: 'as_expected',
        heightCm: null,
        size,
      });
    });

    it('two sizes and she does not say which: none. One size: that one', async () => {
      const p = await newProduct();
      const a = await buyer(p);
      await bought(a, '6-9m', '9-12m');
      const one = await review(a.token, p.productId, { rating: 5 }).expect(201);
      expect(one.body.data).toMatchObject({
        size: null,
        fit: null,
        heightCm: null,
      });
      const b = await buyer(p);
      await bought(b, '6-9m');
      const two = await review(b.token, p.productId, {
        rating: 5,
        // Not something she bought: it is not believed.
        variantId: new Types.ObjectId().toString(),
      }).expect(201);
      expect(two.body.data.size).toMatchObject({ key: '6-9m' });
    });

    it('checks them: known words, a height of a child', async () => {
      const p = await newProduct();
      const s = await buyer(p);
      for (const wrong of [
        { fit: 'huge' },
        { heightCm: 20 },
        { heightCm: 200 },
        { heightCm: 71.5 },
        { variantId: 'x' },
      ]) {
        await review(s.token, p.productId, { rating: 5, ...wrong }).expect(400);
      }
      const res = await review(s.token, p.productId, { rating: 5 });
      await t
        .http()
        .patch(`/reviews/${res.body.data.id}`)
        .set(bearer(s.token))
        .send({ rating: null })
        .expect(400);
      expect(await ratingOf(p.productId)).toMatchObject({ ratingSum: 5 });
    });

    it('everybody sees only a short name', async () => {
      const p = await newProduct();
      const s = await buyer(p);
      await review(s.token, p.productId, { rating: 5 }).expect(201);
      const name = async (authorName: string) => {
        await t.getModel('Review').updateMany({}, { authorName });
        return (await listed(p.slug))[0].authorName;
      };
      expect(await name('Mona Ali Hassan')).toBe('Mona A.');
      expect(await name('منى علي')).toBe('منى ع.');
      expect(await name('Mona')).toBe('Mona');
      expect(await name('Deleted user')).toBeNull();
    });

    it('a deleted account: the review stays, without the height', async () => {
      const p = await newProduct();
      const s = await buyer(p);
      await review(s.token, p.productId, {
        rating: 5,
        heightCm: 71,
        fit: 'big',
      }).expect(201);
      await t.http().delete(`/users/${s.userId}`).set(shop.admin()).expect(200);
      expect((await listed(p.slug))[0]).toMatchObject({
        authorName: null,
        heightCm: null,
        fit: 'big',
      });
    });

    it('the summary: stars, fits, and never the hidden ones', async () => {
      const p = await newProduct();
      const summary = async () =>
        (
          await t
            .http()
            .get(`/store/products/${p.slug}/reviews/summary`)
            .expect(200)
        ).body.data as object;
      expect(await summary()).toEqual({
        count: 0,
        average: null,
        stars: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
        fit: { small: 0, as_expected: 0, big: 0 },
      });
      const ids: string[] = [];
      for (const [rating, fit] of [
        [5, 'as_expected'],
        [4, 'as_expected'],
        [4, 'small'],
        [1, undefined],
      ] as const) {
        const s = await buyer(p);
        const res = await review(s.token, p.productId, { rating, fit });
        expect(res.status).toBe(201);
        ids.push(res.body.data.id as string);
      }
      expect(await summary()).toEqual({
        count: 4,
        average: 3.5,
        stars: { 1: 1, 2: 0, 3: 0, 4: 2, 5: 1 },
        fit: { small: 1, as_expected: 2, big: 0 },
      });
      await t
        .http()
        .post(`/admin/reviews/${ids[2]}/hide`)
        .set(shop.admin())
        .expect(200);
      expect(await summary()).toMatchObject({
        count: 3,
        fit: { small: 0, as_expected: 2, big: 0 },
      });
      await t.http().get('/store/products/nothing/reviews/summary').expect(404);
    });

    it('my reviews of some products only', async () => {
      const p = await newProduct();
      const other = new Types.ObjectId().toString();
      const s = await buyer(p);
      await review(s.token, p.productId, { rating: 5 }).expect(201);
      const mine = async (products: string, status = 200) =>
        (
          await t
            .http()
            .get(`/users/me/reviews?products=${products}`)
            .set(bearer(s.token))
            .expect(status)
        ).body.data as unknown[];
      expect(await mine(`${other},${p.productId}`)).toHaveLength(1);
      expect(await mine(other)).toHaveLength(0);
      await mine('x', 400);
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

  describe('GET /admin/reviews (the dashboard)', () => {
    type Row = Record<string, unknown> & { id: string; authorName: string };
    const get = (path: string, status = 200) =>
      t.http().get(`/admin/reviews${path}`).set(shop.admin()).expect(status);
    const authors = async (query: string) =>
      ((await get(query)).body.data as Row[]).map((r) => r.authorName);

    /** Straight into the database: who may write one is tested above. */
    async function written(
      reviews: { by: string; rating: number; title?: string; body?: string }[],
      product = new Types.ObjectId(),
    ) {
      const day = Date.now() - 1000 * reviews.length;
      const docs = await t.getModel('Review').insertMany(
        reviews.map(({ by, ...review }, i) => ({
          ...review,
          authorName: by,
          product,
          user: new Types.ObjectId(),
          createdAt: new Date(day + 1000 * i),
        })),
      );
      return docs.map((d) => String(d._id));
    }
    const hide = (id: string) =>
      t.http().post(`/admin/reviews/${id}/hide`).set(shop.admin()).expect(200);

    it('every review, the hidden ones too, with its product', async () => {
      const p = await newProduct();
      const [id] = await written(
        [{ by: 'Mona', rating: 2, title: 'Small', body: 'Too small' }],
        new Types.ObjectId(p.productId),
      );
      await hide(id);
      const list = await get('');
      expect(list.body).toMatchObject({ page: 1, totalPages: 1 });
      const product = await t
        .getModel<{ name: string }>('Product')
        .findById(p.productId)
        .lean();
      const row = {
        id,
        authorName: 'Mona',
        rating: 2,
        title: 'Small',
        body: 'Too small',
        hidden: true,
        product: { id: p.productId, name: product!.name, image: null },
      };
      expect(list.body.data).toEqual([expect.objectContaining(row)]);
      expect(list.body.data[0].user).toBeUndefined();
      expect((await get(`/${id}`)).body.data).toMatchObject(row);
      await get(`/${String(new Types.ObjectId())}`, 404);
      await get('/nonsense', 404);
    });

    it('a product that is gone: null, and the review is still there', async () => {
      await written([{ by: 'Mona', rating: 5 }]);
      expect((await get('')).body.data[0].product).toBeNull();
    });

    it('filters, searches, sorts, pages and counts', async () => {
      const ids = await written([
        { by: 'أحمد علي', rating: 5, body: 'الخامة ممتازة' },
        { by: 'Mona Ali', rating: 1, title: 'Bad stitching' },
        { by: 'Sara', rating: 1, body: 'Arrived late' },
      ]);
      await hide(ids[1]);

      expect(await authors('')).toEqual(['Sara', 'Mona Ali', 'أحمد علي']);
      expect(await authors('?sort=oldest&limit=1')).toEqual(['أحمد علي']);
      expect(await authors('?page=2&limit=2')).toEqual(['أحمد علي']);
      expect(await authors('?rating=1')).toEqual(['Sara', 'Mona Ali']);
      expect(await authors('?status=hidden')).toEqual(['Mona Ali']);
      expect(await authors('?status=shown')).toEqual(['Sara', 'أحمد علي']);
      // The name, the title or the text; any way to write the word.
      expect(await authors('?search=احمد')).toEqual(['أحمد علي']);
      expect(await authors('?search=ممتازه')).toEqual(['أحمد علي']);
      expect(await authors('?search=mona%20stitch')).toEqual(['Mona Ali']);
      expect(await authors('?search=mona%20late')).toEqual([]);
      expect(await authors('?search=!!!')).toEqual([]);

      const counts = async (query: string) =>
        (await get(`/status-counts${query}`)).body.data as unknown;
      expect(await counts('')).toEqual({ total: 3, shown: 2, hidden: 1 });
      expect(await counts('?rating=1&status=hidden')).toEqual({
        total: 2,
        shown: 1,
        hidden: 1,
      });
      await get('?rating=6', 400);
      await get('?status=nope', 400);
    });

    it('totals: the average and the bad ones are about what customers see', async () => {
      expect((await get('/totals')).body.data).toEqual({
        total: 0,
        average: null,
        low: 0,
        hidden: 0,
      });
      const ids = await written([
        { by: 'A', rating: 5 },
        { by: 'B', rating: 4 },
        { by: 'C', rating: 2 },
        { by: 'D', rating: 1 },
      ]);
      await hide(ids[3]);
      expect((await get('/totals')).body.data).toEqual({
        total: 4,
        average: 3.7,
        low: 1,
        hidden: 1,
      });
    });
  });
});
