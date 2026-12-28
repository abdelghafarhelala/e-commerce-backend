import './utils/cash-only';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';

/** CARD_PAYMENTS=false: the shop only takes cash on delivery. */
describe('Cash only (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
  });

  it('the website hears it', async () => {
    const { body } = await t.http().get('/store/settings').expect(200);
    expect(body.data.cardPayments).toBe(false);
  });

  it('refuses a card before anything is reserved; cash still works', async () => {
    const s = await shop.shopper();
    const { variantId } = await shop.product({ price: 10000, stock: 5 });
    await shop.addToCart(s.token, variantId);
    const order = {
      addressId: s.addressId,
      expectedTotal: await shop.shownTotal(s.token),
    };
    const refused = await shop
      .checkout(s.token, { ...order, paymentMethod: 'card' })
      .expect(409);
    expect(refused.body.code).toBe('CARD_PAYMENTS_OFF');
    const variants = t.getModel<any>('ProductVariant');
    expect((await variants.findById(variantId).lean()).stock).toBe(5);
    await shop.checkout(s.token, order).expect(201);
  });
});
