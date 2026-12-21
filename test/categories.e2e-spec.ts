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
});
