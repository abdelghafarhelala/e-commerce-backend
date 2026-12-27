import { getConnectionToken } from '@nestjs/mongoose';
import type { Db } from 'mongodb';
import { Connection, Types } from 'mongoose';
import { prepareShop, SHOP_CATEGORIES } from '../src/database/prepare-shop';
import {
  assertSeedable,
  markAsSeeded,
  SEED_MARKS,
} from '../src/database/seed-guard';
import { createTestApp, type TestContext } from './utils/test-app';

describe('A new shop, and what the seed may wipe (e2e)', () => {
  let t: TestContext;
  let db: Db;

  beforeAll(async () => {
    t = await createTestApp({ role: 'api' });
    db = t.app.get<Connection>(getConnectionToken()).db!;
  });
  beforeEach(async () => {
    await t.resetDb();
    await db.collection(SEED_MARKS).deleteMany({});
  });
  afterAll(async () => {
    await db.collection(SEED_MARKS).deleteMany({});
    await t.close();
  });

  const admin = { email: 'owner@shop.test', password: 'a-long-pass-word-1' };

  it('an empty database gets an admin who can log in, categories and lists', async () => {
    await prepareShop(t.app, admin);
    await t.http().post('/auth/login').send(admin).expect(200);
    const main = await db.collection('categories').countDocuments({
      parent: null,
    });
    expect(main).toBe(SHOP_CATEGORIES.length);
    expect(await db.collection('attributes').countDocuments()).toBe(2);
    expect(await db.collection('products').countDocuments()).toBe(0);
  });

  it('never twice, and never into a shop', async () => {
    await prepareShop(t.app, admin);
    await expect(prepareShop(t.app, admin)).rejects.toThrow('not empty');
    expect(await db.collection('users').countDocuments()).toBe(1);
    // ...and the seed can't wipe it.
    await expect(assertSeedable(db)).rejects.toThrow('Refusing to seed');
  });

  describe('the seed', () => {
    const old = new Date('2025-01-01');
    const product = { _id: new Types.ObjectId(), updatedAt: old };
    const add = (name: string, doc: object) =>
      db.collection(name).insertOne({ ...doc });

    it('may fill an empty database, and its own invented data again', async () => {
      await assertSeedable(db);
      await markAsSeeded(db, [product._id]);
      await add('products', product);
      await add('users', { email: 'user1@example.com', role: 'user' });
      await add('users', { email: 'owner@shop.test', role: 'admin' });
      await assertSeedable(db);
    });

    it.each([
      ['an order', 'orders', {}],
      ['a product typed in', 'products', { slug: 'typed-in', updatedAt: old }],
      ['a customer', 'users', { email: 'mona@mail.test', role: 'user' }],
    ])('refuses when there is %s', async (_, collection, doc) => {
      await markAsSeeded(db, [product._id]);
      await add('products', product);
      await add(collection, doc);
      await expect(assertSeedable(db)).rejects.toThrow('Refusing to seed');
    });

    it('refuses when one of its products was changed', async () => {
      await markAsSeeded(db, [product._id]);
      await add('products', {
        ...product,
        updatedAt: new Date(Date.now() + 1000),
      });
      await expect(assertSeedable(db)).rejects.toThrow('changed');
    });

    it('refuses products without its mark (the old test shop)', async () => {
      await add('products', product);
      await expect(assertSeedable(db)).rejects.toThrow('Refusing to seed');
    });
  });
});
