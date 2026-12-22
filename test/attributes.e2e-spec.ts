import { createTestApp, type TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * Phase 10, Step 1: attributes (Color, Size...) were written in October,
 * before we wrote tests first: 22 % of attributes.service.ts ran in any
 * test. Who may call them is already tested (route-access, resource-limits);
 * this file tests what they DO.
 */
describe('Attributes (e2e)', () => {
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
    t.http().post('/attributes').set(bearer(admin)).send(body);

  describe('create', () => {
    it('trims the name and makes the slug from it', async () => {
      const res = await create({ name: '  Shoe Size ' }).expect(201);
      expect(res.body.data).toMatchObject({
        name: 'Shoe Size',
        slug: 'shoe-size',
      });
    });

    it('a slug sent by the admin is cleaned the same way', async () => {
      const res = await create({ name: 'Size', slug: ' Big Size! ' }).expect(
        201,
      );
      expect(res.body.data.slug).toBe('big-size');
    });

    it('an Arabic name gets a slug too (not a 500)', async () => {
      const res = await create({ name: 'اللون' }).expect(201);
      expect(res.body.data.name).toBe('اللون');
      // Arabic letters stay in the slug, as for products.
      expect(res.body.data.slug).toBe('اللون');
      // ... and a second Arabic name gets a DIFFERENT slug.
      const other = await create({ name: 'المقاس' }).expect(201);
      expect(other.body.data.slug).not.toBe(res.body.data.slug);
    });

    it('a name that is only spaces, or has no letter or digit, is refused with 400', async () => {
      await create({ name: '   ' }).expect(400);
      await create({ name: '!!!' }).expect(400);
    });

    it('a name or slug already used: 409', async () => {
      await create({ name: 'Color' }).expect(201);
      await create({ name: 'Color' }).expect(409);
      // Different name, same slug.
      await create({ name: 'color!' }).expect(409);
    });

    it('unknown fields are dropped', async () => {
      const res = await create({ name: 'Material', isAdmin: true }).expect(201);
      expect(res.body.data).not.toHaveProperty('isAdmin');
    });
  });

  // Page lists: { data, page, totalPages } at the top of the body.
  describe('list', () => {
    beforeEach(async () => {
      for (const name of ['Size', 'Color', 'Material', 'Weight']) {
        await create({ name }).expect(201);
      }
    });

    it('sorted by name, with pages', async () => {
      const first = await t
        .http()
        .get('/attributes?limit=3')
        .set(bearer(admin))
        .expect(200);
      expect(first.body.data.map((a: { name: string }) => a.name)).toEqual([
        'Color',
        'Material',
        'Size',
      ]);
      expect(first.body).toMatchObject({ page: 1, totalPages: 2 });
      const second = await t
        .http()
        .get('/attributes?limit=3&page=2')
        .set(bearer(admin))
        .expect(200);
      expect(second.body.data.map((a: { name: string }) => a.name)).toEqual([
        'Weight',
      ]);
    });

    it('search matches name or slug, any case; regex characters are plain text', async () => {
      const res = await t
        .http()
        .get('/attributes?search=COL')
        .set(bearer(admin))
        .expect(200);
      expect(res.body.data.map((a: { name: string }) => a.name)).toEqual([
        'Color',
      ]);
      const regex = await t
        .http()
        .get('/attributes?search=.*')
        .set(bearer(admin))
        .expect(200);
      expect(regex.body.data).toEqual([]);
    });

    it('an empty list still has one page', async () => {
      const res = await t
        .http()
        .get('/attributes?search=nothing-like-this')
        .set(bearer(admin))
        .expect(200);
      expect(res.body).toMatchObject({ data: [], page: 1, totalPages: 1 });
    });
  });

  describe('read, update, delete', () => {
    it('reads one; an unknown or malformed id is 404', async () => {
      const made = await create({ name: 'Color' }).expect(201);
      const id = made.body.data.id as string;
      const res = await t
        .http()
        .get(`/attributes/${id}`)
        .set(bearer(admin))
        .expect(200);
      expect(res.body.data).toMatchObject({ id, name: 'Color', slug: 'color' });
      await t
        .http()
        .get('/attributes/65a000000000000000000000')
        .set(bearer(admin))
        .expect(404);
      await t
        .http()
        .get('/attributes/not-an-id')
        .set(bearer(admin))
        .expect(404);
    });

    it('a new name keeps the old slug (links stay valid); a new slug is cleaned', async () => {
      const made = await create({ name: 'Colour' }).expect(201);
      const id = made.body.data.id as string;
      const renamed = await t
        .http()
        .patch(`/attributes/${id}`)
        .set(bearer(admin))
        .send({ name: ' Color ' })
        .expect(200);
      expect(renamed.body.data).toMatchObject({
        name: 'Color',
        slug: 'colour',
      });
      const reslugged = await t
        .http()
        .patch(`/attributes/${id}`)
        .set(bearer(admin))
        .send({ slug: 'Main Color' })
        .expect(200);
      expect(reslugged.body.data.slug).toBe('main-color');
    });

    it('update: only spaces is 400, a taken name is 409, unknown or malformed id is 404', async () => {
      await create({ name: 'Size' }).expect(201);
      const made = await create({ name: 'Color' }).expect(201);
      const id = made.body.data.id as string;
      await t
        .http()
        .patch(`/attributes/${id}`)
        .set(bearer(admin))
        .send({ name: '  ' })
        .expect(400);
      await t
        .http()
        .patch(`/attributes/${id}`)
        .set(bearer(admin))
        .send({ name: 'Size' })
        .expect(409);
      await t
        .http()
        .patch('/attributes/65a000000000000000000000')
        .set(bearer(admin))
        .send({ name: 'X' })
        .expect(404);
      await t
        .http()
        .patch('/attributes/nope')
        .set(bearer(admin))
        .send({ name: 'X' })
        .expect(404);
    });

    it('delete: then it is gone; deleting again is 404', async () => {
      const made = await create({ name: 'Color' }).expect(201);
      const id = made.body.data.id as string;
      await t.http().delete(`/attributes/${id}`).set(bearer(admin)).expect(200);
      await t.http().get(`/attributes/${id}`).set(bearer(admin)).expect(404);
      await t.http().delete(`/attributes/${id}`).set(bearer(admin)).expect(404);
      await t.http().delete('/attributes/nope').set(bearer(admin)).expect(404);
    });
  });

  describe('used by sizes of products', () => {
    let id: string;
    beforeEach(async () => {
      id = (await create({ name: 'Size' }).expect(201)).body.data.id as string;
      await create({ name: 'Color' }).expect(201);
      await t.getModel('ProductVariant').collection.insertMany([
        { sku: 'A', options: { size: 'S' } },
        { sku: 'B', options: { size: 'M' } },
        { sku: 'C', options: {} },
      ]);
    });

    it('says how many use each', async () => {
      const res = await t
        .http()
        .get('/attributes/usage')
        .set(bearer(admin))
        .expect(200);
      expect(res.body.data).toEqual({ size: 2 });
    });

    it('can be renamed, but not deleted or given another slug', async () => {
      const path = `/attributes/${id}`;
      await t
        .http()
        .patch(path)
        .set(bearer(admin))
        .send({ name: 'المقاس', slug: 'size' })
        .expect(200);
      const answers = [
        await t.http().delete(path).set(bearer(admin)).expect(409),
        await t
          .http()
          .patch(path)
          .set(bearer(admin))
          .send({ slug: 'age' })
          .expect(409),
      ];
      for (const { body } of answers) {
        expect(body).toMatchObject({
          code: 'ATTRIBUTE_IN_USE',
          data: { sizes: 2 },
        });
      }
    });
  });
});
