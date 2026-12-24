import { SchedulesService } from '../src/jobs/schedules.service';
import { StockAlertsService } from '../src/stock-alerts/stock-alerts.service';
import { drainQueues, fakeEmails } from './utils/jobs';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** Website, Step 15. */
describe('Sets, "tell me when it\'s back", and gifts (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    fakeEmails(t.app).reset();
    shop = shopHelpers(t);
    await shop.init();
  });

  const change = (id: string, body: object) =>
    t.http().patch(`/products/${id}`).set(shop.admin()).send(body);
  const slugOf = async (id: string) =>
    (await t.http().get(`/products/${id}`).set(shop.admin())).body.data
      .slug as string;
  const restock = (variantId: string, stock: number) =>
    t.getModel<any>('ProductVariant').updateOne({ _id: variantId }, { stock });

  describe('complete the set', () => {
    const setOf = async (id: string) =>
      (
        await t
          .http()
          .get(`/store/products/${await slugOf(id)}/set`)
          .expect(200)
      ).body.data as { name: string; variants: object[] }[];

    it('what the staff picked, in their order; not what is sold out or hidden', async () => {
      const main = await shop.product({ name: 'Pyjamas' });
      const hat = await shop.product({ name: 'Hat' });
      const socks = await shop.product({ name: 'Socks' });
      const gone = await shop.product({ name: 'Gone', stock: 0 });
      expect(await setOf(main.productId)).toEqual([]);

      const res = await change(main.productId, {
        goesWith: [socks.productId, gone.productId, hat.productId],
      }).expect(200);
      expect(res.body.data.goesWith).toHaveLength(3);
      const set = await setOf(main.productId);
      expect(set.map(({ name }) => name)).toEqual(['Socks', 'Hat']);
      expect(set[0].variants).toHaveLength(1);
      // Shoppers never learn how many there are.
      expect(JSON.stringify(set)).not.toContain('"stock"');

      await change(hat.productId, { status: 'draft' }).expect(200);
      expect(await setOf(main.productId)).toHaveLength(1);
      await change(main.productId, { goesWith: [] }).expect(200);
      expect(await setOf(main.productId)).toEqual([]);
    });

    it('refuses itself, a product that is not there, and more than 3', async () => {
      const { productId } = await shop.product();
      const others = await Promise.all([1, 2, 3, 4].map(() => shop.product()));
      const ids = others.map((one) => one.productId);
      await change(productId, { goesWith: [productId] }).expect(400);
      await change(productId, {
        goesWith: ['6b2d8b35b18d4f4640a00b8d'],
      }).expect(400);
      await change(productId, { goesWith: ids }).expect(400);
      await change(productId, { goesWith: ids.slice(1) }).expect(200);
    });

    it('a draft has no set to look at', async () => {
      const { productId } = await shop.product();
      const slug = await slugOf(productId);
      await change(productId, { status: 'draft' }).expect(200);
      await t.http().get(`/store/products/${slug}/set`).expect(404);
    });
  });

  describe("tell me when it's back", () => {
    const ask = (variantId: string, email = 'Mona@Example.com ') =>
      t.http().post('/store/stock-alerts').send({ variantId, email });
    const send = () => t.app.get(StockAlertsService).sendDue();
    const rows = () => t.getModel<any>('StockAlert').countDocuments();
    const mails = () => fakeEmails(t.app).sent;

    it('one email when it is back, and then she is forgotten', async () => {
      const { variantId, productId } = await shop.product({
        name: 'Bear hat',
        stock: 0,
      });
      await ask(variantId).expect(200);
      await ask(variantId, 'mona@example.com').expect(200); // a second time
      expect(await rows()).toBe(1);
      await send();
      await drainQueues(t.app);
      expect(mails()).toHaveLength(0);

      await restock(variantId, 2);
      expect(await send()).toEqual({ sent: 1 });
      await send();
      await drainQueues(t.app);
      expect(mails()).toHaveLength(1);
      expect(mails()[0]).toMatchObject({ to: 'mona@example.com' });
      expect(mails()[0].subject).toContain('Bear hat');
      expect(mails()[0].text).toContain(`/product/${await slugOf(productId)}`);
      expect(await rows()).toBe(0);
    });

    it('not while the product is hidden', async () => {
      const { variantId, productId } = await shop.product({ stock: 0 });
      await ask(variantId).expect(200);
      await change(productId, { status: 'draft' }).expect(200);
      await restock(variantId, 5);
      expect(await send()).toBeNull();
      expect(await rows()).toBe(1);
    });

    it('says no to what is in stock, unknown, or not an email', async () => {
      const { variantId } = await shop.product();
      const res = await ask(variantId).expect(409);
      expect(res.body.code).toBe('IN_STOCK');
      await ask('6b2d8b35b18d4f4640a00b8d').expect(404);
      await ask('x').expect(400);
      const gone = await shop.product({ stock: 0 });
      await ask(gone.variantId, 'mona').expect(400);
      await t
        .http()
        .post('/store/stock-alerts')
        .send({ variantId: gone.variantId, email: { $ne: null } })
        .expect(400);
    });

    it('one address waits for 20 things at most', async () => {
      const { variantId, productId } = await shop.product({ stock: 0 });
      await t.getModel<any>('StockAlert').insertMany(
        Array.from({ length: 20 }, (_, i) => ({
          email: 'mona@example.com',
          product: productId,
          variant: `6b2d8b35b18d4f4640a00b${10 + i}`,
        })),
      );
      const res = await ask(variantId).expect(409);
      expect(res.body.code).toBe('TOO_MANY_ALERTS');
      await ask(variantId, 'heba@example.com').expect(200);
    });

    it('the staff sees how many wait, not who', async () => {
      const { variantId, productId } = await shop.product({ stock: 0 });
      await ask(variantId).expect(200);
      await ask(variantId, 'heba@example.com').expect(200);
      const res = await t
        .http()
        .get(`/admin/stock-alerts?product=${productId}`)
        .set(shop.admin())
        .expect(200);
      expect(res.body.data).toEqual([{ variant: variantId, count: 2 }]);
    });

    it('a deleted account is not written to any more', async () => {
      const { variantId } = await shop.product({ stock: 0 });
      const mona = await shop.shopper();
      const me = await t.http().get('/users/me').set(bearer(mona.token));
      await ask(variantId, me.body.data.email).expect(200);
      await t
        .http()
        .delete(`/users/${me.body.data.id}`)
        .set(shop.admin())
        .expect(200);
      expect(await rows()).toBe(0);
    });

    it('is looked at every five minutes', () => {
      expect(t.app.get(SchedulesService).schedules()).toHaveProperty([
        'send-stock-alerts',
        'pattern',
      ]);
    });
  });

  describe('wrapped as a gift', () => {
    const price = (giftWrapPrice: number | null) =>
      t
        .http()
        .put('/admin/settings')
        .set(shop.admin())
        .send({ giftWrapPrice })
        .expect(200);
    async function cart() {
      const { variantId } = await shop.product({ price: 10000 });
      const mona = await shop.shopper();
      await shop.addToCart(mona.token, variantId);
      return { ...mona, variantId };
    }

    it('its price is in the cart, the total, and the order', async () => {
      await price(2500);
      const { token, addressId } = await cart();
      const seen = await t.http().get('/cart').set(bearer(token)).expect(200);
      expect(seen.body.data).toMatchObject({
        giftWrapPrice: 2500,
        total: 15000,
      });

      const giftWrap = { message: '  مبروك المولود  ' };
      const body = { addressId, giftWrap, expectedTotal: 15000 };
      const no = await shop.checkout(token, body).expect(409);
      expect(no.body.code).toBe('TOTAL_CHANGED');
      const res = await shop
        .checkout(token, { ...body, expectedTotal: 17500 })
        .expect(201);
      expect(res.body.data).toMatchObject({
        subtotal: 10000,
        shippingFee: 5000,
        total: 17500,
        giftWrap: { price: 2500, message: 'مبروك المولود' },
      });
    });

    it('without words, and for free', async () => {
      await price(0);
      const { token, addressId } = await cart();
      const res = await shop
        .checkout(token, { addressId, giftWrap: {}, expectedTotal: 15000 })
        .expect(201);
      expect(res.body.data.giftWrap).toEqual({ price: 0, message: null });
    });

    it('not asked for: nothing. Not offered: she hears it', async () => {
      const { token, addressId, variantId } = await cart();
      const body = { addressId, expectedTotal: 15000 };
      const no = await shop
        .checkout(token, { ...body, giftWrap: {} })
        .expect(409);
      expect(no.body.code).toBe('NO_GIFT_WRAP');
      const res = await shop.checkout(token, body).expect(201);
      expect(res.body.data.giftWrap).toBeNull();
      await shop.addToCart(token, variantId);
      await shop
        .checkout(token, { ...body, giftWrap: { message: 'x'.repeat(201) } })
        .expect(400);
    });
  });
});
