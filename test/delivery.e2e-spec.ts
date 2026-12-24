import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, validAddress } from './utils/users';

/** Website, Step 7: a delivery price, and days, for each governorate. */
describe('Delivery prices (e2e)', () => {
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

  interface Place {
    governorate: string;
    fee: number;
    minDays: number | null;
    maxDays: number | null;
    returnDays: number | null;
    isActive: boolean;
  }
  const read = async () =>
    (await t.http().get('/store/delivery').expect(200)).body.data as {
      freeFrom: number | null;
      places: Place[];
    };
  const save = (body: object) =>
    t.http().put('/admin/delivery').set(shop.admin()).send(body);
  const place = (governorate: string, change: Partial<Place> = {}): Place => ({
    governorate,
    fee: 5000,
    minDays: null,
    maxDays: null,
    returnDays: 14,
    isActive: true,
    ...change,
  });
  /** Cairo 40 EGP in 1-2 days, Aswan 90 in 4-6, nothing to North Sinai. */
  const usual = {
    freeFrom: 100000,
    places: [
      place('cairo', { fee: 4000, minDays: 1, maxDays: 2 }),
      place('aswan', { fee: 9000, minDays: 4, maxDays: 6 }),
      place('north-sinai', { isActive: false }),
    ],
  };

  describe('the list', () => {
    it('no return days: the dashboard shows none, the website the standard 14', async () => {
      await save({ places: [place('aswan', { returnDays: null })] }).expect(
        200,
      );
      expect((await read()).places).toContainEqual(place('aswan'));
      const admin = await t
        .http()
        .get('/admin/delivery')
        .set(shop.admin())
        .expect(200);
      expect(admin.body.data.places).toContainEqual(
        place('aswan', { returnDays: null }),
      );
    });

    it('nothing saved yet: all 27 cost the price of the settings, no days promised', async () => {
      const { freeFrom, places } = await read();
      expect(freeFrom).toBe(100000);
      expect(places).toHaveLength(27);
      expect(places).toContainEqual(place('cairo'));
    });

    it('an admin saves some of them; the others stay', async () => {
      await save(usual).expect(200);
      const { places } = await read();
      expect(places).toHaveLength(27);
      expect(places).toEqual(expect.arrayContaining(usual.places));
      expect(places).toContainEqual(place('giza'));
      // Again, only one of them.
      await save({ places: [place('giza', { fee: 4500 })] }).expect(200);
      const after = await read();
      expect(after.places).toContainEqual(place('giza', { fee: 4500 }));
      expect(after.places).toEqual(expect.arrayContaining(usual.places));
      expect(after.freeFrom).toBe(100000);
    });

    it('return days by place; a dashboard that does not know them keeps them', async () => {
      await save({
        places: [
          place('cairo', { returnDays: 14 }),
          place('aswan', { returnDays: 21 }),
        ],
      }).expect(200);
      const older: Partial<Place> = place('cairo', { fee: 4500 });
      delete older.returnDays;
      await save({ places: [older] }).expect(200);
      await save({ places: [place('aswan', { returnDays: null })] }).expect(
        200,
      );
      const { places } = await read();
      expect(places).toContainEqual(
        place('cairo', { fee: 4500, returnDays: 14 }),
      );
      expect(places).toContainEqual(place('aswan'));
    });

    it('null: delivery is never free', async () => {
      await save({ freeFrom: null }).expect(200);
      expect((await read()).freeFrom).toBeNull();
    });

    it.each([
      ['a price below zero', { places: [place('cairo', { fee: -1 })] }],
      ['half a piaster', { places: [place('cairo', { fee: 10.5 })] }],
      ['an unknown place', { places: [place('paris')] }],
      [
        'the same place twice',
        { places: [place('cairo'), place('cairo', { fee: 1 })] },
      ],
      [
        'from 5 to 2 days',
        { places: [place('cairo', { minDays: 5, maxDays: 2 })] },
      ],
      [
        'only one of the two days',
        { places: [place('cairo', { minDays: 5, maxDays: null })] },
      ],
      ['no return days', { places: [place('cairo', { returnDays: 0 })] }],
      ['a year to return', { places: [place('cairo', { returnDays: 365 })] }],
      ['free from less than nothing', { freeFrom: -5 }],
    ])('refuses %s', async (_, body) => {
      await save(body).expect(400);
      expect((await read()).places).toContainEqual(place('cairo'));
    });

    it('the audit log says who changed which price', async () => {
      await save(usual).expect(200);
      const log = await t
        .getModel<any>('AuditLog')
        .findOne({ action: 'delivery.update' })
        .lean();
      expect(log.changes).toMatchObject({
        cairo: { from: { fee: 5000 }, to: { fee: 4000, minDays: 1 } },
      });
      expect(log.changes).not.toHaveProperty('giza');
      const list = await t
        .http()
        .get('/admin/audit?group=delivery')
        .set(shop.admin())
        .expect(200);
      expect(list.body.data).toHaveLength(1);
    });
  });

  describe('in the cart, the coupon and the order', () => {
    let s: Awaited<ReturnType<(typeof shop)['shopper']>>;
    beforeEach(async () => {
      const { variantId } = await shop.product({ price: 10000 });
      s = await shop.shopper(); // lives in Cairo
      await shop.addToCart(s.token, variantId);
    });
    const cart = async (query = '') =>
      (await t.http().get(`/cart${query}`).set(bearer(s.token)).expect(200))
        .body.data;

    it('one price everywhere: the cart knows it already', async () => {
      expect(await cart()).toMatchObject({
        shippingFee: 5000,
        shippingVaries: false,
        total: 15000,
      });
    });

    it('different prices: the lowest, and "it depends", until the place is known', async () => {
      await save(usual).expect(200);
      expect(await cart()).toMatchObject({
        shippingFee: 4000,
        shippingVaries: true,
      });
      expect(await cart('?governorate=aswan')).toMatchObject({
        shippingFee: 9000,
        shippingVaries: false,
        total: 19000,
      });
      // The same after a change: the page shows that answer.
      const { items } = await cart();
      const changed = await t
        .http()
        .patch(`/cart/items/${items[0].variantId}?governorate=aswan`)
        .set(bearer(s.token))
        .send({ quantity: 1 })
        .expect(200);
      expect(changed.body.data).toMatchObject({
        shippingFee: 9000,
        total: 19000,
      });
      await t
        .http()
        .get('/cart?governorate=paris')
        .set(bearer(s.token))
        .expect(400);
    });

    it('free from the limit: free to every place', async () => {
      await save({ ...usual, freeFrom: 10000 }).expect(200);
      expect(await cart()).toMatchObject({
        shippingFee: 0,
        shippingVaries: false,
        total: 10000,
      });
    });

    it('never free', async () => {
      await save({ freeFrom: null }).expect(200);
      expect(await cart()).toMatchObject({
        shippingFee: 5000,
        freeShippingThreshold: null,
      });
    });

    it('the coupon counts with the price of the place', async () => {
      await save(usual).expect(200);
      await t
        .http()
        .post('/admin/coupons')
        .set(shop.admin())
        .send({ code: 'TEN', type: 'percent', value: 10 })
        .expect(201);
      const preview = await t
        .http()
        .post('/cart/coupon/preview')
        .set(bearer(s.token))
        .send({ code: 'TEN', governorate: 'aswan' })
        .expect(200);
      expect(preview.body.data).toMatchObject({
        shippingFee: 9000,
        totalAfter: 18000,
      });
    });

    it('the order takes the price of its address, and remembers the days', async () => {
      await save({
        ...usual,
        places: [{ ...usual.places[0], returnDays: 14 }],
      }).expect(200);
      const placed = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 14000 })
        .expect(201);
      expect(placed.body.data).toMatchObject({
        shippingFee: 4000,
        deliveryDays: { min: 1, max: 2 },
        returnDays: 14,
      });
      // Later prices never change an old order.
      await save({
        places: [place('cairo', { fee: 1, returnDays: 3 })],
      }).expect(200);
      const read = await t
        .http()
        .get(`/orders/${placed.body.data.orderNumber}`)
        .set(bearer(s.token))
        .expect(200);
      expect(read.body.data).toMatchObject({
        shippingFee: 4000,
        returnDays: 14,
      });
    });

    it('changed since she looked: TOTAL_CHANGED, with the new one', async () => {
      await save(usual).expect(200);
      const res = await shop
        .checkout(s.token, { addressId: s.addressId, expectedTotal: 15000 })
        .expect(409);
      expect(res.body).toMatchObject({
        code: 'TOTAL_CHANGED',
        data: { shippingFee: 4000, total: 14000 },
      });
    });

    it('a place we do not deliver to: 409, nothing taken', async () => {
      await save(usual).expect(200);
      const address = await t
        .http()
        .post('/addresses')
        .set(bearer(s.token))
        .send({ ...validAddress(), governorate: 'north-sinai' })
        .expect(201);
      const res = await shop
        .checkout(s.token, {
          addressId: address.body.data.id,
          expectedTotal: 15000,
        })
        .expect(409);
      expect(res.body.code).toBe('NO_DELIVERY_THERE');
      expect((await cart()).items).toHaveLength(1);
    });
  });
});
