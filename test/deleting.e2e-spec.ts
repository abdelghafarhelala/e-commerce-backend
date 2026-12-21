import { getConnectionToken } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { PasswordResetService } from '../src/auth/password-reset.service';
import { migration as countDangling } from '../src/database/migrations/2026-12-21-count-dangling-references';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer, validAddress } from './utils/users';

/** Phase 9, Step 4: deleting consistently. */
describe('Deleting consistently (e2e)', () => {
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

  /** A shopper with a delivered order, a review, a wishlist item, a cart line. */
  async function busyShopper() {
    const s = await shop.shopper();
    const p = await shop.product({ price: 20000 });
    await shop.addToCart(s.token, p.variantId, 1);
    const order = await shop
      .checkout(s.token, { addressId: s.addressId, expectedTotal: 25000 })
      .expect(201);
    const orderNumber = order.body.data.orderNumber as string;
    await t
      .getModel('Order')
      .updateOne({ orderNumber }, { status: 'delivered' });
    await t
      .http()
      .post(`/products/${p.productId}/reviews`)
      .set(bearer(s.token))
      .send({ rating: 5, title: 'Great' })
      .expect(201);
    await t
      .http()
      .put(`/users/me/wishlist/${p.productId}`)
      .set(bearer(s.token))
      .expect(200);
    await shop.addToCart(s.token, p.variantId, 1);
    return { ...s, product: p, orderNumber };
  }

  const users = () =>
    t.getModel<{
      email: string;
      name: string;
      phone: string | null;
      deletedAt: Date | null;
      password?: string;
    }>('User');

  describe('users: soft delete + anonymize', () => {
    it('an admin deletes a shopper: the row stays, personal data is gone, their stuff is cleaned up, orders and reviews stay', async () => {
      const s = await busyShopper();
      await t.http().delete(`/users/${s.userId}`).set(shop.admin()).expect(200);

      const row = await users().findById(s.userId).select('+password').lean();
      expect(row).toMatchObject({
        email: `deleted-${s.userId}@deleted.invalid`,
        name: 'Deleted user',
        phone: null,
      });
      expect(row?.deletedAt).toBeInstanceOf(Date);
      expect(row?.password).toBeUndefined();

      const user = new Types.ObjectId(s.userId);
      expect(await t.getModel('Address').countDocuments({ user })).toBe(0);
      expect(await t.getModel('Cart').countDocuments({ user })).toBe(0);
      expect(await t.getModel('WishlistItem').countDocuments({ user })).toBe(0);
      expect(await t.getModel('Session').countDocuments({ user })).toBe(0);

      // The order still loads, with its totals, and says who: "Deleted user".
      const order = await t
        .http()
        .get(`/admin/orders/${s.orderNumber}`)
        .set(shop.admin())
        .expect(200);
      expect(order.body.data).toMatchObject({
        total: 25000,
        customer: {
          id: s.userId,
          name: 'Deleted user',
          email: null,
          deleted: true,
        },
      });
      // The review stays (the product's average too), under "Deleted user".
      const reviews = await t
        .http()
        .get(
          `/store/products/${(await t.getModel<{ slug: string }>('Product').findById(s.product.productId).lean())!.slug}/reviews`,
        )
        .expect(200);
      expect(reviews.body.data[0]).toMatchObject({
        rating: 5,
        authorName: 'Deleted user',
      });
    });

    it('the same email can sign up again', async () => {
      const s = await shop.shopper();
      await t.http().delete(`/users/${s.userId}`).set(shop.admin()).expect(200);
      await t
        .http()
        .post('/auth/register')
        .send({
          email: s.email,
          password: 'a brand new password',
          name: 'Back again',
          phone: '+201000000009',
          gender: 'female',
        })
        .expect(201);
    });

    it("a deleted user's token, refresh, login and forgot-password all fail", async () => {
      const s = await shop.shopper();
      const login = await t
        .http()
        .post('/auth/login')
        .send({ email: s.email, password: 'User12345' })
        .expect(200);
      await t.http().delete(`/users/${s.userId}`).set(shop.admin()).expect(200);

      await t
        .http()
        .get('/users/me')
        .set(bearer(login.body.data.accessToken as string))
        .expect(401);
      await t
        .http()
        .post('/auth/refresh')
        .send({ refreshToken: login.body.data.refreshToken })
        .expect(401);
      await t
        .http()
        .post('/auth/login')
        .send({ email: s.email, password: 'User12345' })
        .expect(401);
      await t
        .http()
        .post('/auth/login')
        .send({
          email: `deleted-${s.userId}@deleted.invalid`,
          password: 'User12345',
        })
        .expect(401);
      // Forgot-password answers the same for everyone (so nobody learns
      // which emails have accounts); the worker then makes no link.
      await t
        .http()
        .post('/auth/forgot-password')
        .send({ email: s.email })
        .expect(200);
      const resets = t.app.get(PasswordResetService);
      expect(await resets.issue(s.email)).toBeNull();
      expect(
        await resets.issue(`deleted-${s.userId}@deleted.invalid`),
      ).toBeNull();
    });

    it('deleted users are not in the admin list, and GET /users/:id is a 404', async () => {
      const a = await shop.shopper();
      const b = await shop.shopper();
      await t.http().delete(`/users/${a.userId}`).set(shop.admin()).expect(200);
      const list = await t
        .http()
        .get('/users?limit=100')
        .set(shop.admin())
        .expect(200);
      const ids = (list.body.data as { id: string }[]).map((u) => u.id);
      expect(ids).toContain(b.userId);
      expect(ids).not.toContain(a.userId);
      await t.http().get(`/users/${a.userId}`).set(shop.admin()).expect(404);
      // Deleting twice: 404, nothing changes.
      await t.http().delete(`/users/${a.userId}`).set(shop.admin()).expect(404);
    });

    it('"delete my account" needs the password again', async () => {
      const s = await busyShopper();
      await t
        .http()
        .delete('/users/me')
        .set(bearer(s.token))
        .send({ password: 'wrong password' })
        .expect(401);
      await t
        .http()
        .delete('/users/me')
        .set(bearer(s.token))
        .send({})
        .expect(400);
      expect((await users().findById(s.userId).lean())?.deletedAt).toBeNull();

      await t
        .http()
        .delete('/users/me')
        .set(bearer(s.token))
        .send({ password: 'User12345' })
        .expect(200);
      expect(
        (await users().findById(s.userId).lean())?.deletedAt,
      ).toBeInstanceOf(Date);
      await t.http().get('/users/me').set(bearer(s.token)).expect(401);
    });

    it('addresses are removed with the account', async () => {
      const s = await shop.shopper();
      await t
        .http()
        .post('/addresses')
        .set(bearer(s.token))
        .send(validAddress())
        .expect(201);
      await t.http().delete(`/users/${s.userId}`).set(shop.admin()).expect(200);
      expect(await t.getModel('Address').countDocuments()).toBe(0);
    });
  });

  describe('categories', () => {
    it('a category with products: 409 CATEGORY_IN_USE; with subcategories too; an empty one is deleted', async () => {
      const p = await shop.product();
      const product = await t
        .getModel<{ category: Types.ObjectId }>('Product')
        .findById(p.productId)
        .lean();
      const used = String(product!.category);
      const res = await t
        .http()
        .delete(`/categories/${used}`)
        .set(shop.admin())
        .expect(409);
      expect(res.body).toMatchObject({
        code: 'CATEGORY_IN_USE',
        data: { products: 1, subcategories: 0 },
      });

      const parent = await t
        .http()
        .post('/categories')
        .set(shop.admin())
        .send({ name: 'Parent' })
        .expect(201);
      await t
        .http()
        .post('/categories')
        .set(shop.admin())
        .send({ name: 'Child', parent: parent.body.data.id })
        .expect(201);
      const withChild = await t
        .http()
        .delete(`/categories/${parent.body.data.id}`)
        .set(shop.admin())
        .expect(409);
      expect(withChild.body.data).toMatchObject({ subcategories: 1 });

      const empty = await t
        .http()
        .post('/categories')
        .set(shop.admin())
        .send({ name: 'Empty' })
        .expect(201);
      await t
        .http()
        .delete(`/categories/${empty.body.data.id}`)
        .set(shop.admin())
        .expect(200);
    });

    it('archived products count too: they still point to the category', async () => {
      const p = await shop.product();
      await t
        .getModel('Product')
        .updateOne(
          { _id: new Types.ObjectId(p.productId) },
          { status: 'archived' },
        );
      const product = await t
        .getModel<{ category: Types.ObjectId }>('Product')
        .findById(p.productId)
        .lean();
      await t
        .http()
        .delete(`/categories/${String(product!.category)}`)
        .set(shop.admin())
        .expect(409);
    });
  });

  describe('old data', () => {
    it('the migration counts orders pointing to missing or deleted users, and products pointing to missing categories (it changes nothing)', async () => {
      const gone = await busyShopper();
      const deleted = await busyShopper();
      // Before Phase 9 a delete REMOVED the user: simulate that old data.
      await t
        .getModel('User')
        .deleteOne({ _id: new Types.ObjectId(gone.userId) });
      await t
        .http()
        .delete(`/users/${deleted.userId}`)
        .set(shop.admin())
        .expect(200);
      const orphan = await shop.product();
      await t
        .getModel('Product')
        .updateOne(
          { _id: new Types.ObjectId(orphan.productId) },
          { category: new Types.ObjectId() },
        );

      const lines: string[] = [];
      const db = t.app.get<Connection>(getConnectionToken()).db!;
      await countDangling.up({ db, log: (l) => lines.push(l) });
      expect(lines.join('\n')).toContain(
        'orders whose user no longer exists: 1',
      );
      expect(lines.join('\n')).toContain('orders whose user was deleted: 1');
      expect(lines.join('\n')).toContain(
        'products whose category no longer exists: 1',
      );

      // The admin view of the "gone" user's order: "Deleted user" too.
      const order = await t
        .http()
        .get(`/admin/orders/${gone.orderNumber}`)
        .set(shop.admin())
        .expect(200);
      expect(order.body.data.customer).toMatchObject({
        name: 'Deleted user',
        deleted: true,
      });
    });
  });

  describe('the other classic tool: a partial unique index (learning test)', () => {
    it('unique among ACTIVE rows only: two deleted rows may share an email, two active rows may not', async () => {
      const db = t.app.get<Connection>(getConnectionToken()).db!;
      const people = db.collection('partial_index_lesson');
      await people.drop().catch(() => undefined);
      await people.createIndex(
        { email: 1 },
        { unique: true, partialFilterExpression: { deletedAt: null } },
      );

      await people.insertOne({ email: 'a@x.com', deletedAt: new Date() });
      await people.insertOne({ email: 'a@x.com', deletedAt: new Date() }); // fine: not in the index
      await people.insertOne({ email: 'a@x.com', deletedAt: null }); // fine: the only active one
      await expect(
        people.insertOne({ email: 'a@x.com', deletedAt: null }),
      ).rejects.toMatchObject({
        code: 11000,
      });
      await people.drop();
    });
  });
});
