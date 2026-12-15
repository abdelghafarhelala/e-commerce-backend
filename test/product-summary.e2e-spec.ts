import { Types } from 'mongoose';
import { MAINTENANCE_QUEUE } from '../src/jobs/queues';
import { PaymentJobsService } from '../src/orders/payment-jobs.service';
import { drainQueues, queueOf } from './utils/jobs';
import { paymentHelpers } from './utils/payments';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * Phase 6, Step 5: every product keeps a SUMMARY of its variants
 * (minPrice, maxPrice, inStock, hasDiscount), so the storefront filters read
 * products only. A copy can go stale, so: one test per place in the code
 * that changes prices, stock or variants, plus the nightly check.
 */
interface Summary {
  minPrice: number | null;
  maxPrice: number | null;
  inStock: boolean;
  hasDiscount: boolean;
}

describe('Product summary (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let admin: Record<string, string>;
  let categoryId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    admin = shop.admin();
    const token = admin.Authorization.replace('Bearer ', '');
    categoryId = await t.createCategory(token, `Cat ${Date.now()}`);
  });
  afterAll(() => t.close());

  const summaryOf = async (productId: string): Promise<Summary> => {
    const p = await t
      .getModel<Record<string, unknown>>('Product')
      .findById(productId)
      .lean<Summary>();
    if (!p) throw new Error(`no product ${productId}`);
    return {
      minPrice: p.minPrice ?? null,
      maxPrice: p.maxPrice ?? null,
      inStock: p.inStock,
      hasDiscount: p.hasDiscount,
    };
  };

  /** A published product with two variants: 100.00 (stock 2) and 300.00 (stock 0). */
  async function twoVariantProduct() {
    const res = await t
      .http()
      .post('/products')
      .set(admin)
      .send({
        name: `Shirt ${new Types.ObjectId().toString()}`,
        category: categoryId,
        status: 'published',
        variants: [
          {
            sku: `S-${Date.now()}-A`,
            price: 10000,
            stock: 2,
            options: { size: 'S' },
          },
          {
            sku: `S-${Date.now()}-B`,
            price: 30000,
            stock: 0,
            options: { size: 'L' },
          },
        ],
      })
      .expect(201);
    const data = res.body.data;
    return {
      productId: data.id as string,
      cheap: data.variants[0].id as string,
      dear: data.variants[1].id as string,
    };
  }

  describe('admin writes', () => {
    it('creating a product fills the summary', async () => {
      const { productId } = await twoVariantProduct();
      expect(await summaryOf(productId)).toEqual({
        minPrice: 10000,
        maxPrice: 30000,
        inStock: true,
        hasDiscount: false,
      });
    });

    it('a product discount changes the prices and hasDiscount', async () => {
      const { productId } = await twoVariantProduct();
      await t
        .http()
        .patch(`/products/${productId}`)
        .set(admin)
        .send({ discountType: 'percentage', discountValue: 10 })
        .expect(200);
      expect(await summaryOf(productId)).toMatchObject({
        minPrice: 9000,
        maxPrice: 27000,
        hasDiscount: true,
      });

      await t
        .http()
        .patch(`/products/${productId}`)
        .set(admin)
        .send({ discountType: null, discountValue: null })
        .expect(200);
      expect(await summaryOf(productId)).toMatchObject({
        minPrice: 10000,
        hasDiscount: false,
      });
    });

    it('adding a cheaper variant lowers minPrice', async () => {
      const { productId } = await twoVariantProduct();
      await t
        .http()
        .post(`/products/${productId}/variants`)
        .set(admin)
        .send({
          sku: `S-${Date.now()}-C`,
          price: 5000,
          stock: 1,
          options: { size: 'XS' },
        })
        .expect(201);
      expect((await summaryOf(productId)).minPrice).toBe(5000);
    });

    it('editing a variant price, discount or switching it off updates the summary', async () => {
      const { productId, cheap, dear } = await twoVariantProduct();

      await t
        .http()
        .patch(`/products/${productId}/variants/${dear}`)
        .set(admin)
        .send({ price: 40000 })
        .expect(200);
      expect((await summaryOf(productId)).maxPrice).toBe(40000);

      await t
        .http()
        .patch(`/products/${productId}/variants/${dear}`)
        .set(admin)
        .send({ discountType: 'amount', discountValue: 35000 })
        .expect(200);
      expect(await summaryOf(productId)).toMatchObject({
        minPrice: 5000,
        maxPrice: 10000,
        hasDiscount: true,
      });

      // Switching off the only variant with stock: not in stock any more.
      await t
        .http()
        .patch(`/products/${productId}/variants/${cheap}`)
        .set(admin)
        .send({ isActive: false })
        .expect(200);
      expect(await summaryOf(productId)).toMatchObject({
        minPrice: 5000,
        maxPrice: 5000,
        inStock: false,
      });
    });

    it('deleting a variant updates the summary', async () => {
      const { productId, cheap } = await twoVariantProduct();
      await t
        .http()
        .delete(`/products/${productId}/variants/${cheap}`)
        .set(admin)
        .expect(200);
      expect(await summaryOf(productId)).toEqual({
        minPrice: 30000,
        maxPrice: 30000,
        inStock: false,
        hasDiscount: false,
      });
    });

    it('archiving a product (all variants switched off) empties the summary', async () => {
      const { productId } = await twoVariantProduct();
      await t.http().delete(`/products/${productId}`).set(admin).expect(200);
      expect(await summaryOf(productId)).toEqual({
        minPrice: null,
        maxPrice: null,
        inStock: false,
        hasDiscount: false,
      });
    });

    it('an inventory adjustment to 0 and back flips inStock', async () => {
      const { productId, cheap } = await twoVariantProduct();
      const adjust = (quantity: number) =>
        t
          .http()
          .post(`/products/variants/${cheap}/inventory/adjust`)
          .set(admin)
          .send({ quantity, reason: 'count' })
          .expect(201);

      await adjust(-2);
      expect((await summaryOf(productId)).inStock).toBe(false);
      await adjust(5);
      expect((await summaryOf(productId)).inStock).toBe(true);
    });
  });

  describe('orders and payments', () => {
    it('checkout of the last unit marks it out of stock; cancelling brings it back', async () => {
      const p = await shop.product({ price: 10000, stock: 1 });
      const s = await shop.shopper();
      await shop.addToCart(s.token, p.variantId, 1);
      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: await shop.shownTotal(s.token),
        })
        .expect(201);
      expect((await summaryOf(p.productId)).inStock).toBe(false);

      await t
        .http()
        .post(`/orders/${res.body.data.orderNumber}/cancel`)
        .set(bearer(s.token))
        .send({ reason: 'changed my mind' })
        .expect(200);
      expect((await summaryOf(p.productId)).inStock).toBe(true);
    });

    it('the payment deadline gives stock back; a late payment takes it again', async () => {
      const pay = paymentHelpers(t, shop);
      const jobs = t.app.get(PaymentJobsService);
      const { order, p, providerRef } = await pay.cardOrder({
        stock: 2,
        quantity: 2,
      });
      expect((await summaryOf(p.productId)).inStock).toBe(false);

      await jobs.releaseExpired(new Date(Date.now() + 60 * 60_000));
      expect((await summaryOf(p.productId)).inStock).toBe(true);

      await pay
        .deliver({ providerRef, status: 'succeeded', amount: order.total })
        .expect(200);
      expect((await summaryOf(p.productId)).inStock).toBe(false);
    });
  });

  describe('the nightly check', () => {
    it('finds a summary we broke on purpose, logs it and fixes it', async () => {
      const good = await twoVariantProduct();
      const broken = await twoVariantProduct();
      // Simulate a forgotten write path: change the copy behind the code's back.
      await t
        .getModel<Record<string, unknown>>('Product')
        .updateOne(
          { _id: broken.productId },
          { $set: { minPrice: 1, inStock: false } },
        );

      await queueOf(t.app, MAINTENANCE_QUEUE).add(
        'check-product-summaries',
        {},
      );
      await drainQueues(t.app);

      expect((await summaryOf(broken.productId)).minPrice).toBe(10000);
      expect((await summaryOf(broken.productId)).inStock).toBe(true);
      expect((await summaryOf(good.productId)).minPrice).toBe(10000);

      const [job] = await queueOf(t.app, MAINTENANCE_QUEUE).getJobs([
        'completed',
      ]);
      expect(job.returnvalue).toEqual({ checked: 2, fixed: 1 });
    });
  });

  describe('the storefront filters read the summary', () => {
    it('price filter matches the shown ("from") price, after discount', async () => {
      const a = await twoVariantProduct(); // from 100.00
      const b = await twoVariantProduct(); // from 100.00, then 20% off -> 80.00
      await t
        .http()
        .patch(`/products/${b.productId}`)
        .set(admin)
        .send({ discountType: 'percentage', discountValue: 20 })
        .expect(200);

      const res = await t
        .http()
        .get('/store/products?minPrice=9000&maxPrice=20000')
        .expect(200);
      const ids = res.body.data.map((p: { id: string }) => p.id);
      expect(ids).toEqual([a.productId]);

      const cheap = await t
        .http()
        .get('/store/products?maxPrice=8500&hasDiscount=true')
        .expect(200);
      expect(cheap.body.data.map((p: { id: string }) => p.id)).toEqual([
        b.productId,
      ]);
    });

    it('inStock=true hides products with no stock left', async () => {
      const inStock = await twoVariantProduct();
      const soldOut = await twoVariantProduct();
      await t
        .http()
        .post(`/products/variants/${soldOut.cheap}/inventory/adjust`)
        .set(admin)
        .send({ quantity: -2, reason: 'count' })
        .expect(201);

      const res = await t
        .http()
        .get('/store/products?inStock=true')
        .expect(200);
      expect(res.body.data.map((p: { id: string }) => p.id)).toEqual([
        inStock.productId,
      ]);
    });
  });
});
