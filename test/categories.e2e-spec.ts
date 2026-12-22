import { Types } from 'mongoose';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * Phase 10, Step 1: found while testing attributes. Categories made their
 * slug with an English-only rule, so an Arabic name ("ملابس") became an
 * empty slug and the save failed with a 500. The shop sells in Egypt.
 */
describe('Category names and slugs (e2e)', () => {
  let t: TestContext;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    admin = await t.loginAsAdmin();
  });
  afterAll(() => t.close());

  const create = (body: object) =>
    t.http().post('/categories').set(bearer(admin)).send(body);

  it('an Arabic name gets an Arabic slug (not a 500)', async () => {
    const res = await create({ name: 'ملابس رجالي' }).expect(201);
    expect(res.body.data).toMatchObject({
      name: 'ملابس رجالي',
      slug: 'ملابس-رجالي',
    });
    // The store's category tree shows it.
    const tree = await t.http().get('/store/categories/tree').expect(200);
    expect(JSON.stringify(tree.body.data)).toContain('ملابس-رجالي');
  });

  it('a slug typed by the admin is cleaned like a name', async () => {
    const res = await create({
      name: 'Shoes',
      slug: ' Running Shoes! ',
    }).expect(201);
    expect(res.body.data.slug).toBe('running-shoes');
    const changed = await t
      .http()
      .patch(`/categories/${res.body.data.id}`)
      .set(bearer(admin))
      .send({ slug: 'Trail Shoes' })
      .expect(200);
    expect(changed.body.data.slug).toBe('trail-shoes');
  });

  it('a name of only spaces, or with no letter or digit, is a 400', async () => {
    await create({ name: '   ' }).expect(400);
    await create({ name: '!!!' }).expect(400);
  });

  // Step 6 of the dashboard: "Shoes" under Girls and under Boys is normal.
  describe('the same name in two places', () => {
    it('gets its parent in the slug, then a number', async () => {
      const girls = await create({ name: 'Girls' }).expect(201);
      const inGirls = { name: 'Shoes', parent: girls.body.data.id as string };
      const slugOf = async (body: object) =>
        (await create(body).expect(201)).body.data.slug as string;

      expect(await slugOf({ name: 'Shoes' })).toBe('shoes');
      expect(await slugOf(inGirls)).toBe('girls-shoes');
      expect(await slugOf(inGirls)).toBe('girls-shoes-2');
      expect(await slugOf({ name: 'Shoes' })).toBe('shoes-2');
    });

    it('a slug the admin typed is never changed: taken is a 409', async () => {
      await create({ name: 'Shoes' }).expect(201);
      await create({ name: 'Other', slug: 'shoes' }).expect(409);
    });
  });

  describe('moving a category', () => {
    const move = (id: string, parent: string | null) =>
      t.http().patch(`/categories/${id}`).set(bearer(admin)).send({ parent });
    const make = async (name: string, parent: string | null = null) =>
      (await create({ name, parent }).expect(201)).body.data.id as string;

    it('never inside itself or what is in it: the branch would vanish', async () => {
      const baby = await make('Baby');
      const sleep = await make('Sleep', baby);
      const pajamas = await make('Pajamas', sleep);
      for (const inside of [baby, sleep, pajamas]) {
        const res = await move(baby, inside).expect(400);
        expect(res.body.code).toBe('CATEGORY_LOOP');
      }
      // Other moves work, also up and to the top.
      await move(pajamas, baby).expect(200);
      await move(sleep, pajamas).expect(200);
      await move(sleep, null).expect(200);
    });

    it('two admins at the same moment can not make a circle together', async () => {
      const a = await make('A');
      const b = await make('B');
      const answers = await Promise.all([move(a, b), move(b, a)]);
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 400]);
    });
  });

  it('how many products each has, archived ones too', async () => {
    const id = await t.createCategory(admin, 'Full');
    await t.createCategory(admin, 'Empty');
    const products = t.getModel('Product').collection;
    const category = new Types.ObjectId(id);
    await products.insertMany(
      ['published', 'archived'].map((status, i) => ({
        name: status,
        slug: `p-${i}`,
        category,
        status,
      })),
    );
    const res = await t
      .http()
      .get('/categories/product-counts')
      .set(bearer(admin))
      .expect(200);
    expect(res.body.data).toEqual({ [id]: 2 });
  });

  describe('a name and a description in Arabic too', () => {
    const both = {
      name: 'Pajamas',
      nameAr: ' بيجامات ',
      description: 'Soft cotton',
      descriptionAr: 'قطن ناعم',
    };
    const saved = { ...both, nameAr: 'بيجامات' };

    it('are saved, changed, and shown in the shop', async () => {
      const made = await create(both).expect(201);
      expect(made.body.data).toMatchObject({ ...saved, slug: 'pajamas' });
      const tree = () => t.http().get('/store/categories/tree').expect(200);
      expect((await tree()).body.data[0]).toMatchObject(saved);

      await t
        .http()
        .patch(`/categories/${made.body.data.id}`)
        .set(bearer(admin))
        .send({ nameAr: 'بيجامات قطن' })
        .expect(200);
      expect((await tree()).body.data[0]).toMatchObject({
        name: 'Pajamas',
        nameAr: 'بيجامات قطن',
      });
    });

    it('are not required, but an empty Arabic name is a 400', async () => {
      const made = await create({ name: 'Old' }).expect(201);
      expect(made.body.data.nameAr).toBeNull();
      await create({ name: 'New', nameAr: '  ' }).expect(400);
      await create({ name: 'New', nameAr: 'ا'.repeat(81) }).expect(400);
    });
  });
});
