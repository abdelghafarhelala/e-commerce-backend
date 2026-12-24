import { Types } from 'mongoose';
import { shopHelpers } from './utils/shop';
import { bannerImageUrls, readyUpload } from './utils/storage';
import { createTestApp, type TestContext } from './utils/test-app';

const DAY = 24 * 3600_000;
const inDays = (days: number) =>
  new Date(Date.now() + days * DAY).toISOString();

/** The home page's big banner and its occasions, changed in the dashboard. */
describe('Banners (e2e)', () => {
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

  const picture = () => readyUpload(t.getModel, { purpose: 'banner-image' });
  const uploadOf = (id: string) =>
    t.getModel<any>('Upload').findById(id).lean();
  const post = (body: object) =>
    t.http().post('/admin/banners').set(shop.admin()).send(body);
  const patch = (id: string, body: object) =>
    t.http().patch(`/admin/banners/${id}`).set(shop.admin()).send(body);
  const top = async (more: object = {}) => ({
    place: 'top',
    titleAr: 'عيد سعيد',
    titleEn: 'Happy Eid',
    linkTo: 'girls',
    imageId: await picture(),
    wideImageId: await picture(),
    ...more,
  });
  const occasion = async (more: object = {}) => ({
    place: 'occasion',
    titleAr: 'هدايا السبوع',
    titleEn: 'Newborn gifts',
    linkTo: 'newborn',
    imageId: await picture(),
    ...more,
  });
  const make = async (body: object) =>
    (await post(body).expect(201)).body.data as { id: string; state: string };
  const store = async () =>
    (await t.http().get('/store/banners').expect(200)).body.data;
  const list = async () =>
    (await t.http().get('/admin/banners').set(shop.admin()).expect(200)).body
      .data as { id: string; state: string }[];

  it('nothing made yet: the website shows its own', async () => {
    expect(await store()).toEqual({ top: null, occasions: [] });
  });

  it('a banner is on the website at once, with both pictures', async () => {
    await store(); // now it is in the cache
    const body = await top({ secondAr: ' لكل الصغننين ', noteEn: '' });
    const { id } = await make(body);
    expect((await store()).top).toEqual({
      id,
      titleAr: 'عيد سعيد',
      titleEn: 'Happy Eid',
      secondAr: 'لكل الصغننين',
      secondEn: null,
      noteAr: null,
      noteEn: null,
      buttonAr: null,
      buttonEn: null,
      linkTo: 'girls',
      linkCategory: null,
      linkWords: null,
      image: { ...bannerImageUrls(body.imageId), width: 1200, height: 1600 },
      wideImage: {
        ...bannerImageUrls(body.wideImageId),
        width: 1200,
        height: 1600,
      },
    });
    expect((await uploadOf(body.imageId)).attachedTo).toEqual({
      kind: 'banner',
      id: new Types.ObjectId(id),
    });
  });

  it('the one that started last wins; the others wait', async () => {
    const winter = await make(await top({ startsAt: inDays(-20) }));
    const eid = await make(
      await top({ startsAt: inDays(-1), endsAt: inDays(3) }),
    );
    const summer = await make(await top({ startsAt: inDays(60) }));
    expect((await store()).top.id).toBe(eid.id);
    const states = Object.fromEntries(
      (await list()).map(({ id, state }) => [id, state]),
    );
    expect(states).toEqual({
      [winter.id]: 'behind',
      [eid.id]: 'live',
      [summer.id]: 'scheduled',
    });

    await patch(eid.id, { isActive: false }).expect(200);
    expect((await store()).top.id).toBe(winter.id);
  });

  it('a kept answer still looks at the clock', async () => {
    const { id } = await make(
      await top({
        startsAt: inDays(-1),
        endsAt: new Date(Date.now() + 1500).toISOString(),
      }),
    );
    expect((await store()).top.id).toBe(id);
    await new Promise((resolve) => setTimeout(resolve, 1600));
    expect((await store()).top).toBeNull();
  });

  it('occasions stand beside each other, at most six', async () => {
    for (let i = 0; i < 7; i++) {
      await make(await occasion({ titleEn: `Gift ${i}` }));
    }
    const { top: big, occasions } = await store();
    expect(big).toBeNull();
    expect(occasions.map((one: any) => one.titleEn)).toEqual(
      [6, 5, 4, 3, 2, 1].map((i) => `Gift ${i}`),
    );
  });

  it('a link to a category, also after its address changed or it is gone', async () => {
    const made = await t
      .http()
      .post('/categories')
      .set(shop.admin())
      .send({ name: 'Gifts' })
      .expect(201);
    const linkCategoryId = made.body.data.id as string;
    await make(await occasion({ linkTo: 'category', linkCategoryId }));
    const link = async () => (await store()).occasions[0];
    expect((await link()).linkCategory).toBe('gifts');

    const category = `/categories/${linkCategoryId}`;
    await t
      .http()
      .patch(category)
      .set(shop.admin())
      .send({ slug: 'baby-gifts' })
      .expect(200);
    expect((await link()).linkCategory).toBe('baby-gifts');

    await t.http().delete(category).set(shop.admin()).expect(200);
    expect(await link()).toMatchObject({ linkTo: 'all', linkCategory: null });
  });

  it('what no longer belongs to the link is forgotten', async () => {
    const { id } = await make(
      await occasion({ linkTo: 'search', linkWords: 'فستان عيد' }),
    );
    expect((await store()).occasions[0].linkWords).toBe('فستان عيد');
    await patch(id, { linkTo: 'sale' }).expect(200);
    expect((await store()).occasions[0]).toMatchObject({
      linkTo: 'sale',
      linkWords: null,
    });
  });

  it('a new picture: the old one is free again', async () => {
    const body = await top();
    const { id } = await make(body);
    const newer = await picture();
    await patch(id, { wideImageId: newer }).expect(200);
    expect((await store()).top.wideImage).toMatchObject(bannerImageUrls(newer));
    expect((await uploadOf(body.wideImageId)).attachedTo).toBeNull();
    expect((await uploadOf(body.imageId)).attachedTo).not.toBeNull();
  });

  it('deleted: gone from the website, its pictures free', async () => {
    const body = await top();
    const { id } = await make(body);
    await t.http().delete(`/admin/banners/${id}`).set(shop.admin()).expect(200);
    expect((await store()).top).toBeNull();
    expect((await uploadOf(body.imageId)).attachedTo).toBeNull();
    await patch(id, { titleEn: 'x' }).expect(404);
  });

  it.each([
    ['no Arabic title', { titleAr: '  ' }],
    ['a title that does not fit', { titleEn: 'x'.repeat(25) }],
    ['an unknown place', { place: 'footer' }],
    ['an address of our own choice', { linkTo: 'https://example.com' }],
    ['a category without saying which', { linkTo: 'category' }],
    [
      'a category that does not exist',
      { linkTo: 'category', linkCategoryId: new Types.ObjectId().toString() },
    ],
    ['a search without words', { linkTo: 'search', linkWords: ' ' }],
    ['a big banner without the computer picture', { wideImageId: null }],
    ['a picture that is not a banner', { imageId: 'product' }],
    ['days the wrong way round', { startsAt: inDays(2), endsAt: inDays(1) }],
  ])('refuses %s', async (_, wrong) => {
    const body = { ...(await top()), ...wrong };
    if (body.imageId === 'product')
      body.imageId = await readyUpload(t.getModel);
    await post(body).expect(400);
    expect(await list()).toEqual([]);
  });

  it('a change is checked together with what was there', async () => {
    const { id } = await make(await top({ startsAt: inDays(5) }));
    await patch(id, { endsAt: inDays(4) }).expect(400);
    await patch(id, { linkTo: 'search' }).expect(400);
    await patch(id, { wideImageId: null }).expect(400);
  });

  it('the audit log knows who changed what', async () => {
    const { id } = await make(await top());
    await patch(id, { titleEn: 'Eid Mubarak' }).expect(200);
    const { body } = await t
      .http()
      .get('/admin/audit?group=delivery')
      .set(shop.admin())
      .expect(200);
    expect(body.data.map((line: any) => line.action)).toEqual([
      'banner.update',
      'banner.create',
    ]);
    expect(body.data[0].changes).toEqual({
      titleEn: { from: 'Happy Eid', to: 'Eid Mubarak' },
    });
  });

  it('the audit log knows what a banner is called, also a deleted one', async () => {
    const { id } = await make(await top());
    const lines = async (search: string) =>
      (
        await t
          .http()
          .get('/admin/audit')
          .query({ search })
          .set(shop.admin())
          .expect(200)
      ).body.data as { target: object }[];
    const names = { name: 'Happy Eid', nameAr: 'عيد سعيد' };
    expect((await lines('سعيد'))[0].target).toMatchObject({
      ...names,
      exists: true,
    });
    await t.http().delete(`/admin/banners/${id}`).set(shop.admin()).expect(200);
    const after = await lines('happy');
    expect(after).toHaveLength(2);
    expect(after[0].target).toMatchObject({ ...names, exists: false });
  });
});
