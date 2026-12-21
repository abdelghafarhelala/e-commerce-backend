import { getConnectionToken } from '@nestjs/mongoose';
import type { Db } from 'mongodb';
import { Connection, Types } from 'mongoose';
import { migration as fillDiscount } from '../src/database/migrations/2026-12-21-fill-discount-object';
import { ProductSummaryService } from '../src/products/product-summary.service';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * Phase 9, Step 5: { discountType, discountValue } becomes
 * { discount: { type, value } } in the DATABASE, with no downtime:
 * expand -> migrate -> contract. The API keeps discountType/discountValue:
 * the database shape and the API shape are two different contracts.
 */
describe('Reshaping the discount fields (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let db: Db;

  beforeAll(async () => {
    t = await createTestApp();
    db = t.app.get<Connection>(getConnectionToken()).db!;
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
  });
  afterAll(() => t.close());

  const raw = (collection: 'products' | 'product_variants', id: string) =>
    db.collection(collection).findOne({ _id: new Types.ObjectId(id) });

  /** A product with 10 % off on the product, made through the API. */
  async function discounted(price = 20000) {
    const p = await shop.product({ price, stock: 50 });
    await t
      .http()
      .patch(`/products/${p.productId}`)
      .set(shop.admin())
      .send({ discountType: 'percentage', discountValue: 10 })
      .expect(200);
    const doc = await raw('products', p.productId);
    return { ...p, slug: doc!.slug as string };
  }

  /** What a shopper pays: the shop page, the cart, and checkout. */
  async function pricesFor(p: { slug: string; variantId: string }) {
    const page = await t.http().get(`/store/products/${p.slug}`).expect(200);
    const s = await shop.shopper();
    await shop.addToCart(s.token, p.variantId, 1);
    const cart = await t.http().get('/cart').set(bearer(s.token)).expect(200);
    const expectedTotal = await shop.shownTotal(s.token);
    const order = await shop
      .checkout(s.token, { addressId: s.addressId, expectedTotal })
      .expect(201);
    return {
      page: page.body.data.variants[0].effectivePrice as number,
      cart: cart.body.data.subtotal as number,
      order: order.body.data.items[0].finalUnitPrice as number,
    };
  }

  describe('5.1 expand: write both shapes, read either', () => {
    it('the app writes BOTH shapes, on products and variants', async () => {
      const p = await discounted();
      expect(await raw('products', p.productId)).toMatchObject({
        discount: { type: 'percentage', value: 10 },
        discountType: 'percentage',
        discountValue: 10,
      });

      const v = await t
        .http()
        .post(`/products/${p.productId}/variants`)
        .set(shop.admin())
        .send({
          options: { Size: 'XL' },
          price: 30000,
          stock: 5,
          discountType: 'amount',
          discountValue: 5000,
        })
        .expect(201);
      expect(
        await raw('product_variants', v.body.data.id as string),
      ).toMatchObject({
        discount: { type: 'amount', value: 5000 },
        discountType: 'amount',
        discountValue: 5000,
      });

      // Removing the discount clears both.
      await t
        .http()
        .patch(`/products/${p.productId}`)
        .set(shop.admin())
        .send({ discountType: null, discountValue: null })
        .expect(200);
      expect(await raw('products', p.productId)).toMatchObject({
        discount: null,
        discountType: null,
        discountValue: null,
      });
    });

    it('OLD data (only discountType/discountValue) is still priced right in the shop, the cart and checkout', async () => {
      const p = await discounted(20000);
      // As if saved before this deploy: no `discount` field at all.
      await db
        .collection('products')
        .updateOne(
          { _id: new Types.ObjectId(p.productId) },
          { $unset: { discount: '' } },
        );
      await t.app.get(ProductSummaryService).refresh(p.productId);

      expect(await pricesFor(p)).toEqual({
        page: 18000,
        cart: 18000,
        order: 18000,
      });
      const doc = await raw('products', p.productId);
      expect(doc).toMatchObject({ minPrice: 18000, hasDiscount: true });
    });

    it('NEW data (only `discount`) is priced right too', async () => {
      const p = await discounted(20000);
      await db
        .collection('products')
        .updateOne(
          { _id: new Types.ObjectId(p.productId) },
          { $unset: { discountType: '', discountValue: '' } },
        );
      expect(await pricesFor(p)).toEqual({
        page: 18000,
        cart: 18000,
        order: 18000,
      });
    });

    it('the API keeps discountType and discountValue (the app and dashboard do not change)', async () => {
      const p = await discounted();
      const res = await t
        .http()
        .get(`/products/${p.productId}`)
        .set(shop.admin())
        .expect(200);
      expect(res.body.data).toMatchObject({
        discountType: 'percentage',
        discountValue: 10,
      });
      const store = await t.http().get(`/store/products/${p.slug}`).expect(200);
      expect(store.body.data.variants[0].effectiveDiscount).toEqual({
        discountType: 'percentage',
        discountValue: 10,
      });
    });

    it('orders are snapshots: their discountType/discountValue are never reshaped', async () => {
      const p = await discounted(20000);
      const s = await shop.shopper();
      await shop.addToCart(s.token, p.variantId, 1);
      const placed = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: await shop.shownTotal(s.token),
        })
        .expect(201);
      const order = await db
        .collection('orders')
        .findOne({ orderNumber: placed.body.data.orderNumber });
      expect(order!.items[0]).toMatchObject({
        discountType: 'percentage',
        discountValue: 10,
      });
      expect(order!.items[0].discount).toBeUndefined();
    });
  });

  describe('5.2 migrate: fill `discount` on every old document', () => {
    /** Turns a product and its variant into "saved before the expand deploy". */
    async function makeOld(p: { productId: string; variantId: string }) {
      await db
        .collection('products')
        .updateOne(
          { _id: new Types.ObjectId(p.productId) },
          { $unset: { discount: '' } },
        );
      await db.collection('product_variants').updateOne(
        { _id: new Types.ObjectId(p.variantId) },
        {
          $unset: { discount: '' },
          $set: { discountType: 'amount', discountValue: 1000 },
        },
      );
    }

    const run = async () => {
      const lines: string[] = [];
      await fillDiscount.up({ db, log: (l) => lines.push(l) });
      return lines.join('\n');
    };

    it('converts old documents, leaves new ones alone, and a second run changes nothing', async () => {
      const old = await discounted();
      await makeOld(old);
      const plain = await shop.product(); // no discount at all
      await db
        .collection('products')
        .updateOne(
          { _id: new Types.ObjectId(plain.productId) },
          { $unset: { discount: '' } },
        );
      const fresh = await discounted(); // already has both shapes
      const before = await raw('products', fresh.productId);

      const first = await run();
      expect(await raw('products', old.productId)).toMatchObject({
        discount: { type: 'percentage', value: 10 },
      });
      expect(await raw('product_variants', old.variantId)).toMatchObject({
        discount: { type: 'amount', value: 1000 },
      });
      expect((await raw('products', plain.productId))!.discount).toBeNull();
      expect(await raw('products', fresh.productId)).toEqual(before);
      expect(first).toContain('products: 2 filled');
      expect(first).toContain('product_variants: 1 filled');

      const second = await run();
      expect(second).toContain('products: 0 filled');
      expect(second).toContain('product_variants: 0 filled');
    });

    it('works in batches: more documents than one batch', async () => {
      const p = await discounted();
      const productId = new Types.ObjectId(p.productId);
      const docs = Array.from({ length: 2500 }, (_, i) => ({
        product: productId,
        sku: `OLD-${i}`,
        price: 1000,
        stock: 1,
        isActive: false,
        discountType: i % 2 ? 'percentage' : null,
        discountValue: i % 2 ? 5 : null,
      }));
      await db.collection('product_variants').insertMany(docs);

      expect(await run()).toContain('product_variants: 2500 filled');
      expect(
        await db
          .collection('product_variants')
          .countDocuments({ discount: { $exists: false } }),
      ).toBe(0);
      expect(
        await db
          .collection('product_variants')
          .countDocuments({ 'discount.type': 'percentage' }),
      ).toBe(1250);
    });
  });
});
