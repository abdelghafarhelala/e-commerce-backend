import { getConnectionToken } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { WISHLIST_MAX_ITEMS } from '../src/wishlist/wishlist.service';
import { countQueries } from './utils/query-plans';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** Phase 9, Step 3: a unique pair, idempotent add/remove, and no N+1. */
describe('Wishlist (e2e)', () => {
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

  const add = (token: string, productId: string) =>
    t.http().put(`/users/me/wishlist/${productId}`).set(bearer(token));
  const remove = (token: string, productId: string) =>
    t.http().delete(`/users/me/wishlist/${productId}`).set(bearer(token));
  const list = (token: string, query = '') =>
    t.http().get(`/users/me/wishlist${query}`).set(bearer(token));

  it('adding twice is not an error: one row (a double tap is harmless)', async () => {
    const s = await shop.shopper();
    const p = await shop.product({ price: 15000 });
    await add(s.token, p.productId).expect(200);
    await add(s.token, p.productId).expect(200);
    // Even at the very same moment.
    await Promise.all([add(s.token, p.productId), add(s.token, p.productId)]);
    expect(await t.getModel('WishlistItem').countDocuments()).toBe(1);
  });

  it('removing twice, or something never added, is fine too', async () => {
    const s = await shop.shopper();
    const p = await shop.product();
    await add(s.token, p.productId).expect(200);
    await remove(s.token, p.productId).expect(200);
    await remove(s.token, p.productId).expect(200);
    await remove(s.token, new Types.ObjectId().toString()).expect(200);
    expect(await t.getModel('WishlistItem').countDocuments()).toBe(0);
  });

  it('the same product for two users: two rows; the unique { user, product } index exists', async () => {
    const a = await shop.shopper();
    const b = await shop.shopper();
    const p = await shop.product();
    await add(a.token, p.productId).expect(200);
    await add(b.token, p.productId).expect(200);
    expect(await t.getModel('WishlistItem').countDocuments()).toBe(2);

    const indexes = await t.getModel('WishlistItem').collection.indexes();
    expect(indexes).toContainEqual(
      expect.objectContaining({ key: { user: 1, product: 1 }, unique: true }),
    );
  });

  it('lists newest first with the CURRENT name, price and stock', async () => {
    const s = await shop.shopper();
    const first = await shop.product({ price: 10000, name: 'Old name' });
    const second = await shop.product({ price: 30000, stock: 0 });
    await add(s.token, first.productId).expect(200);
    await add(s.token, second.productId).expect(200);
    await t
      .http()
      .patch(`/products/${first.productId}`)
      .set(shop.admin())
      .send({ name: 'New name' })
      .expect(200);

    const res = await list(s.token).expect(200);
    const items = res.body.data as Record<string, unknown>[];
    expect(items.map((i) => i.productId)).toEqual([
      second.productId,
      first.productId,
    ]);
    expect(items[1]).toMatchObject({
      name: 'New name',
      price: 10000,
      inStock: true,
      available: true,
    });
    expect(items[0]).toMatchObject({
      price: 30000,
      inStock: false,
      available: true,
    });
    expect(items[0].addedAt).toBeDefined();
  });

  it('an archived product stays in the list, greyed out (available: false)', async () => {
    const s = await shop.shopper();
    const p = await shop.product();
    await add(s.token, p.productId).expect(200);
    await t
      .getModel('Product')
      .updateOne(
        { _id: new Types.ObjectId(p.productId) },
        { status: 'archived' },
      );
    const res = await list(s.token).expect(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      productId: p.productId,
      available: false,
    });
  });

  it('a product that is gone entirely still shows, as unavailable', async () => {
    const s = await shop.shopper();
    const p = await shop.product();
    await add(s.token, p.productId).expect(200);
    await t
      .getModel('Product')
      .deleteOne({ _id: new Types.ObjectId(p.productId) });
    const res = await list(s.token).expect(200);
    expect(res.body.data[0]).toMatchObject({
      productId: p.productId,
      available: false,
      name: null,
    });
  });

  it('unknown or draft product: 404; a bad id: 404', async () => {
    const s = await shop.shopper();
    await add(s.token, new Types.ObjectId().toString()).expect(404);
    await add(s.token, 'not-an-id').expect(404);
    const draft = await t
      .http()
      .post('/products')
      .set(shop.admin())
      .send({
        name: `Draft ${new Types.ObjectId().toString()}`,
        category: (
          await t.getModel<{ _id: Types.ObjectId }>('Category').findOne().lean()
        )?._id.toString(),
        status: 'draft',
        price: 1000,
        stock: 1,
      })
      .expect(201);
    await add(s.token, draft.body.data.id as string).expect(404);
  });

  it(`at most ${WISHLIST_MAX_ITEMS} items: the next one is 409 WISHLIST_FULL`, async () => {
    const s = await shop.shopper();
    const p = await shop.product();
    // Fill it directly (setup): 200 HTTP calls would test nothing more.
    await t.getModel('WishlistItem').insertMany(
      Array.from({ length: WISHLIST_MAX_ITEMS }, () => ({
        user: new Types.ObjectId(s.userId),
        product: new Types.ObjectId(),
      })),
    );
    const res = await add(s.token, p.productId).expect(409);
    expect(res.body.code).toBe('WISHLIST_FULL');
  });

  it('cursor pages, and ?limit above 100 is a 400', async () => {
    const s = await shop.shopper();
    for (let i = 0; i < 3; i++) {
      await add(s.token, (await shop.product()).productId).expect(200);
    }
    const first = await list(s.token, '?limit=2').expect(200);
    expect(first.body.data).toHaveLength(2);
    expect(first.body.hasMore).toBe(true);
    const second = await list(
      s.token,
      `?limit=2&after=${first.body.nextCursor}`,
    ).expect(200);
    expect(second.body.data).toHaveLength(1);
    await list(s.token, '?limit=101').expect(400);
  });

  it('no N+1: the same number of database questions for 1 item or 50', async () => {
    const connection = t.app.get<Connection>(getConnectionToken());
    const one = await shop.shopper();
    const many = await shop.shopper();
    await add(one.token, (await shop.product()).productId).expect(200);
    const products = await Promise.all(
      Array.from({ length: 50 }, () => shop.product()),
    );
    for (const p of products) await add(many.token, p.productId).expect(200);

    const few = await countQueries(connection, () =>
      list(one.token, '?limit=100').expect(200),
    );
    const lots = await countQueries(connection, () =>
      list(many.token, '?limit=100').expect(200),
    );
    expect(lots).toEqual(few);
    // wishlist rows, products ($in), their variants, and the option lists
    expect(few.reads).toBeLessThanOrEqual(5);
  });

  it('each one has the same `product` as the shop lists; null when it is gone', async () => {
    const s = await shop.shopper();
    const p = await shop.product({ price: 15000 });
    const old = await shop.product();
    await add(s.token, old.productId).expect(200);
    await add(s.token, p.productId).expect(200);
    await t
      .getModel('Product')
      .updateOne(
        { _id: new Types.ObjectId(old.productId) },
        { status: 'archived' },
      );

    const inShop = await t.http().get('/store/products').expect(200);
    const [mine, gone] = (await list(s.token).expect(200)).body.data as Record<
      string,
      unknown
    >[];
    expect(mine.product).toEqual(inShop.body.data[0]);
    // Never the numbers that only the shop may see.
    expect(JSON.stringify(mine.product)).not.toContain('"stock"');
    expect(gone).toMatchObject({ productId: old.productId, product: null });
  });

  it('/ids: only the ids, all of them, newest first, and only mine', async () => {
    const s = await shop.shopper();
    const other = await shop.shopper();
    const first = await shop.product();
    const second = await shop.product();
    await add(s.token, first.productId).expect(200);
    await add(s.token, second.productId).expect(200);
    const ids = (token: string) =>
      t.http().get('/users/me/wishlist/ids').set(bearer(token)).expect(200);
    expect((await ids(s.token)).body.data).toEqual([
      second.productId,
      first.productId,
    ]);
    expect((await ids(other.token)).body.data).toEqual([]);
    await t.http().get('/users/me/wishlist/ids').expect(401);
  });

  it('needs a login', async () => {
    await t.http().get('/users/me/wishlist').expect(401);
  });
});
