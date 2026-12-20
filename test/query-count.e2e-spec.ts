import { getConnectionToken } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { countQueries } from './utils/query-plans';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * Phase 6, Step 7: proving there is no N+1.
 *
 * N+1 = one question for a list, then one more for EACH item in it. The
 * test: ask for a short list and a long list, and count the database
 * questions. Without N+1, the count doesn't grow with the list.
 */
describe('Database questions per request (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;
  let products: { productId: string; variantId: string }[];

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    products = [];
    for (let i = 0; i < 30; i++) {
      products.push(await shop.product({ price: 10000, stock: 50 }));
    }
  });
  afterAll(() => t.close());

  const connection = () => t.app.get<Connection>(getConnectionToken());
  const count = (fn: () => Promise<unknown>) => countQueries(connection(), fn);

  it('product list: the same questions for 5 or 30 products', async () => {
    const few = await count(() =>
      t.http().get('/store/products?limit=5').expect(200),
    );
    const many = await count(() =>
      t.http().get('/store/products?limit=30').expect(200),
    );
    expect(many).toEqual(few);
    // products + categories ($in) + variants ($in)
    expect(few.reads).toBe(3);
  });

  it('product page: the same questions for 2 or 20 variants', async () => {
    const withVariants = async (n: number) => {
      const res = await t
        .http()
        .post('/products')
        .set(shop.admin())
        .send({
          name: `Shirt ${n} ${new Types.ObjectId().toString()}`,
          category: (
            await t
              .getModel<{ _id: Types.ObjectId }>('Category')
              .findOne()
              .lean()
          )?._id.toString(),
          status: 'published',
          variants: Array.from({ length: n }, (_, i) => ({
            sku: `V-${n}-${i}-${Date.now()}`,
            price: 10000 + i,
            stock: 1,
            options: { size: `S${i}` },
          })),
        })
        .expect(201);
      return res.body.data.slug as string;
    };
    const small = await withVariants(2);
    const big = await withVariants(20);

    const few = await count(() =>
      t
        .http()
        .get(`/store/products/${encodeURIComponent(small)}`)
        .expect(200),
    );
    const many = await count(() =>
      t
        .http()
        .get(`/store/products/${encodeURIComponent(big)}`)
        .expect(200),
    );
    expect(many).toEqual(few);
  });

  it('cart: the same questions for 1 or 10 items', async () => {
    const cartWith = async (n: number) => {
      const s = await shop.shopper();
      for (let i = 0; i < n; i++) {
        await shop.addToCart(s.token, products[i].variantId, 1);
      }
      return s.token;
    };
    const one = await cartWith(1);
    const ten = await cartWith(10);

    const few = await count(() =>
      t.http().get('/cart').set(bearer(one)).expect(200),
    );
    const many = await count(() =>
      t.http().get('/cart').set(bearer(ten)).expect(200),
    );
    expect(many).toEqual(few);
  });

  it('checkout: reads do not grow with the lines; writes grow by exactly one stock update per line', async () => {
    const checkoutWith = async (n: number) => {
      const s = await shop.shopper();
      for (let i = 0; i < n; i++) {
        await shop.addToCart(s.token, products[i].variantId, 1);
      }
      const expectedTotal = await shop.shownTotal(s.token);
      return count(() =>
        shop
          .checkout(s.token, { addressId: s.addressId, expectedTotal })
          .expect(201),
      );
    };
    const one = await checkoutWith(1);
    const five = await checkoutWith(5);

    expect(five.reads).toBe(one.reads);
    // Taking stock is one atomic "check and take" per line, on purpose
    // (Phase 1): that's the only thing allowed to grow.
    expect(five.writes - one.writes).toBe(4);
    expect(
      five.byCollection.product_variants - one.byCollection.product_variants,
    ).toBe(4);
  });

  it('my orders: the same questions for 1 or 5 orders', async () => {
    const shopperWithOrders = async (n: number) => {
      const s = await shop.shopper();
      for (let i = 0; i < n; i++) {
        await shop.addToCart(s.token, products[i].variantId, 1);
        const res = await shop
          .checkout(s.token, {
            addressId: s.addressId,
            expectedTotal: await shop.shownTotal(s.token),
          })
          .expect(201);
        // Delivered, like real past orders: at most 3 cash-on-delivery
        // orders may be open at once (Phase 8, decision 8).
        await t
          .getModel('Order')
          .updateOne(
            { orderNumber: res.body.data.orderNumber as string },
            { status: 'delivered' },
          );
      }
      return s.token;
    };
    const one = await shopperWithOrders(1);
    const five = await shopperWithOrders(5);

    const few = await count(() =>
      t.http().get('/orders').set(bearer(one)).expect(200),
    );
    const many = await count(() =>
      t.http().get('/orders').set(bearer(five)).expect(200),
    );
    expect(many).toEqual(few);
  });

  it('admin orders list: the same questions for a page of 2 or 10 orders', async () => {
    const few = await count(() =>
      t.http().get('/admin/orders?limit=2').set(shop.admin()).expect(200),
    );
    const many = await count(() =>
      t.http().get('/admin/orders?limit=10').set(shop.admin()).expect(200),
    );
    expect(many).toEqual(few);
  });
});
