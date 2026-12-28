import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';

/** What the owner changes in the dashboard, and the website shows. */
describe('Shop settings (e2e)', () => {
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

  const read = async () =>
    (await t.http().get('/store/settings').expect(200)).body.data;
  const save = (body: object) =>
    t.http().put('/admin/settings').set(shop.admin()).send(body);

  it('nothing saved yet: nothing to show, and the customer pays returns', async () => {
    expect(await read()).toEqual({
      whatsapp: null,
      phone: null,
      email: null,
      hoursAr: null,
      hoursEn: null,
      facebook: null,
      instagram: null,
      tiktok: null,
      announcementAr: null,
      announcementEn: null,
      returnShipping: 'customer',
      returnRulesAr: null,
      returnRulesEn: null,
      giftWrapPrice: null,
      cardPayments: true,
    });
  });

  it('the website sees a change at once; what is not sent stays', async () => {
    await read(); // now it is in the cache
    await save({
      whatsapp: '01012345678',
      phone: '19123',
      announcementAr: '  الشحن علينا النهارده  ',
      facebook: 'https://www.facebook.com/shop',
      returnShipping: 'shop',
    }).expect(200);
    await save({ email: 'hello@example.com' }).expect(200);
    expect(await read()).toMatchObject({
      whatsapp: '201012345678',
      phone: '19123',
      announcementAr: 'الشحن علينا النهارده',
      facebook: 'https://www.facebook.com/shop',
      returnShipping: 'shop',
      email: 'hello@example.com',
    });
  });

  it.each(['+201012345678', '01012345678'])(
    'WhatsApp written as %s: one way in the database',
    async (whatsapp) => {
      const { body } = await save({ whatsapp }).expect(200);
      expect(body.data.whatsapp).toBe('201012345678');
    },
  );

  it.each([null, '', '   '])('%j takes it away again', async (whatsapp) => {
    await save({ whatsapp: '01012345678' }).expect(200);
    await save({ whatsapp }).expect(200);
    expect((await read()).whatsapp).toBeNull();
  });

  it.each([
    ['a WhatsApp number that is too short', { whatsapp: '0101234' }],
    ['letters in the phone', { phone: 'call me' }],
    ['a wrong email', { email: 'hello@' }],
    ['a link that runs code', { facebook: 'javascript:alert(1)' }],
    ['a link without https', { facebook: 'http://facebook.com/shop' }],
    ['another site', { instagram: 'https://example.com/instagram.com' }],
    ['a site that looks like it', { tiktok: 'https://eviltiktok.com/@shop' }],
    ['a very long announcement', { announcementAr: 'أ'.repeat(121) }],
    ['nobody pays', { returnShipping: null }],
    ['somebody else pays', { returnShipping: 'courier' }],
  ])('refuses %s', async (_, body) => {
    await save(body).expect(400);
  });

  it('a field we do not know is never saved', async () => {
    const { body } = await save({ color: 'red' }).expect(200);
    expect(body.data).not.toHaveProperty('color');
  });

  it('the audit log says what changed, and stays quiet when nothing did', async () => {
    await save({ whatsapp: '01012345678', returnShipping: 'customer' });
    await save({ whatsapp: '01012345678' }).expect(200);
    const list = await t
      .http()
      .get('/admin/audit?group=delivery')
      .set(shop.admin())
      .expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      action: 'settings.update',
      changes: { whatsapp: { from: null, to: '201012345678' } },
    });
    expect(list.body.data[0].changes).not.toHaveProperty('returnShipping');
  });
});
