import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { STARTER_LISTS } from '../src/attributes/starter-lists';
import { migration as fillHeights } from '../src/database/migrations/2026-12-27-fill-size-heights';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

/** Website, Step 11: the size chart, "which size?", and saved children. */
describe('Children and their sizes (e2e)', () => {
  let t: TestContext;
  let sizeListId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    const { name, slug, kind, values } = STARTER_LISTS.size;
    const list = await t
      .getModel<any>('Attribute')
      .create({ name, slug, kind, values });
    sizeListId = list.id;
  });

  /** "2026-12-27", in Egypt. */
  const day = (daysAgo = 0) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(
      Date.now() - daysAgo * 86_400_000,
    );
  const monthsAgo = (months: number) => day(Math.round(months * 30.4375));

  describe('the size chart', () => {
    const save = async (sizes: object[], token?: string) =>
      t
        .http()
        .put(`/attributes/${sizeListId}/size-chart`)
        .set(bearer(token ?? (await t.loginAsAdmin())))
        .send({ sizes });
    const chart = async () =>
      (await t.http().get('/store/sizes').expect(200)).body.data as {
        key: string;
        minHeightCm: number;
        maxHeightCm: number;
      }[];

    it('everybody reads it: small ones first', async () => {
      const sizes = await chart();
      expect(sizes).toHaveLength(11);
      expect(sizes[2]).toEqual({
        key: '6-9m',
        name: '6-9 months',
        nameAr: '6-9 شهور',
        order: 3,
        ageGroup: '6-12m',
        minHeightCm: 69,
        maxHeightCm: 74,
      });
    });

    it('an admin changes many lines at once, and the shop sees it at once', async () => {
      await chart(); // now it is in the cache
      const res = await save([
        { key: '6-9m', minHeightCm: 70, maxHeightCm: 76 },
        { key: '9-12m', minHeightCm: 77, maxHeightCm: 80 },
        { key: '6-7y', minHeightCm: null, maxHeightCm: null },
      ]);
      expect(res.status).toBe(200);
      const sizes = await chart();
      expect(sizes).toHaveLength(10);
      expect(sizes[2]).toMatchObject({ minHeightCm: 70, maxHeightCm: 76 });
      expect(sizes[1]).toMatchObject({ minHeightCm: 63, maxHeightCm: 68 });
    });

    it('all or nothing, and only an admin', async () => {
      const good = { key: '6-9m', minHeightCm: 70, maxHeightCm: 76 };
      const before = await chart();
      for (const bad of [
        { key: '9-12m', minHeightCm: 90, maxHeightCm: 80 },
        { key: '9-12m', minHeightCm: 77, maxHeightCm: null },
        { key: '9-12m', minHeightCm: 77 },
        { key: '9-12m', minHeightCm: 5, maxHeightCm: 80 },
      ]) {
        expect((await save([good, bad])).status).toBe(400);
      }
      const unknown = { ...good, key: 'xxl' };
      expect((await save([good, unknown])).status).toBe(404);
      const { token } = await registerShopper(t);
      expect((await save([good], token)).status).toBe(403);
      expect(await chart()).toEqual(before);
    });

    it('the migration fills what is empty, and nothing else', async () => {
      const db = t.app.get<Connection>(getConnectionToken()).db!;
      const list = db.collection<any>('attributes');
      const values: any[] = STARTER_LISTS.size.values.map((value) => ({
        ...value,
        minHeightCm: undefined,
        maxHeightCm: undefined,
      }));
      for (const value of values) {
        delete value.minHeightCm;
        delete value.maxHeightCm;
      }
      values[2] = { ...values[2], minHeightCm: 66, maxHeightCm: 72 };
      values.push({ ...values[0], key: 'xl', name: 'XL', nameAr: 'كبير' });
      await list.updateOne({ kind: 'size' }, { $set: { values } });

      const lines: string[] = [];
      const run = () => fillHeights.up({ db, log: (l) => lines.push(l) });
      await run();
      const after = await list.findOne({ kind: 'size' });
      expect(after.values[2]).toMatchObject({ minHeightCm: 66 });
      expect(after.values[10]).toMatchObject({
        minHeightCm: 117,
        maxHeightCm: 122,
      });
      expect(after.values[11]).not.toHaveProperty('minHeightCm');
      expect(lines).toEqual(['10 sizes got their height', 'Still without: XL']);
      await run();
      expect(lines[2]).toBe('0 sizes got their height');
      expect(await list.findOne({ kind: 'size' })).toEqual(after);
    });
  });

  describe('which size? (no account)', () => {
    const find = (query: string) => t.http().get(`/store/sizes/find?${query}`);

    it('from the height, or from the age', async () => {
      const res = await find('cm=71').expect(200);
      expect(res.body.data).toMatchObject({
        size: { key: '6-9m' },
        nextSize: { key: '9-12m' },
      });
      const byAge = await find('months=30').expect(200);
      expect(byAge.body.data.size.key).toBe('2-3y');
      // She knows both: the height says more.
      const both = await find('months=30&cm=71').expect(200);
      expect(both.body.data.size.key).toBe('6-9m');
    });

    it('taller than all of them: none. Nonsense: 400', async () => {
      const res = await find('cm=150').expect(200);
      expect(res.body.data).toEqual({ size: null, nextSize: null });
      await find('').expect(400);
      await find('cm=7').expect(400);
      await find('cm=abc').expect(400);
      await find('months=-1').expect(400);
    });
  });

  describe('her children', () => {
    let token: string;
    beforeEach(async () => {
      ({ token } = await registerShopper(t));
    });
    const add = (body: object = {}) =>
      t
        .http()
        .post('/children')
        .set(bearer(token))
        .send({ name: 'ياسين', birthday: monthsAgo(8), ...body });
    const list = async () =>
      (await t.http().get('/children').set(bearer(token)).expect(200)).body
        .data;
    const rows = () => t.getModel<any>('Child');

    it('a name, a birthday and a height give a size', async () => {
      const res = await add({ heightCm: 71, photo: 'x', gender: 'boy' });
      expect(res.status).toBe(201);
      const child = res.body.data;
      expect(child).toEqual({
        id: child.id,
        name: 'ياسين',
        birthday: monthsAgo(8),
        heights: [{ on: day(), cm: 71 }],
        size: expect.objectContaining({ key: '6-9m', nameAr: '6-9 شهور' }),
        nextSize: expect.objectContaining({ key: '9-12m' }),
        by: 'height',
        isNearNext: false,
        measureAgain: false,
      });
      expect(await list()).toEqual([child]);
      const saved = (await rows().findOne().lean()) as object;
      expect(Object.keys(saved).sort()).toEqual(
        [
          '_id',
          'user',
          'name',
          'birthday',
          'heights',
          'createdAt',
          'updatedAt',
          '__v',
        ].sort(),
      );
    });

    it('without a height: by the birthday', async () => {
      const { data } = (await add().expect(201)).body;
      expect(data).toMatchObject({
        heights: [],
        size: { key: '6-9m' },
        by: 'age',
        measureAgain: true,
      });
    });

    it('measured again: a line for each day, the last one today counts', async () => {
      const { id } = (await add({ heightCm: 60 }).expect(201)).body.data;
      await rows().updateOne({ _id: id }, { 'heights.0.on': monthsAgo(3) });
      const measure = (cm: unknown) =>
        t
          .http()
          .put(`/children/${id}/heights/today`)
          .set(bearer(token))
          .send({ cm });
      await measure(17).expect(400);
      await measure('71').expect(400);
      await measure(17.5).expect(400);
      await measure(90).expect(200);
      const res = await measure(73).expect(200);
      expect(res.body.data).toMatchObject({
        heights: [
          { on: monthsAgo(3), cm: 60 },
          { on: day(), cm: 73 },
        ],
        size: { key: '6-9m' },
        isNearNext: true,
      });
      const less = await t
        .http()
        .delete(`/children/${id}/heights/${monthsAgo(3)}`)
        .set(bearer(token))
        .expect(200);
      expect(less.body.data.heights).toEqual([{ on: day(), cm: 73 }]);
    });

    it('keeps the last 60 heights', async () => {
      const { id } = (await add().expect(201)).body.data;
      const heights = Array.from({ length: 60 }, (_, i) => ({
        on: day(100 - i),
        cm: 70,
      }));
      await rows().updateOne({ _id: id }, { heights });
      const res = await t
        .http()
        .put(`/children/${id}/heights/today`)
        .set(bearer(token))
        .send({ cm: 71 })
        .expect(200);
      expect(res.body.data.heights).toHaveLength(60);
      expect(res.body.data.heights[0].on).toBe(day(99));
      expect(res.body.data.heights[59]).toEqual({ on: day(), cm: 71 });
    });

    it('another name or birthday. No height from before the birth stays', async () => {
      const { id } = (await add({ heightCm: 71 }).expect(201)).body.data;
      await rows().updateOne({ _id: id }, { 'heights.0.on': monthsAgo(3) });
      const change = (body: object) =>
        t.http().patch(`/children/${id}`).set(bearer(token)).send(body);
      const named = await change({ name: ' $name ' }).expect(200);
      expect(named.body.data).toMatchObject({
        name: '$name',
        birthday: monthsAgo(8),
      });
      expect(named.body.data.heights).toHaveLength(1);
      const younger = await change({ birthday: monthsAgo(1) }).expect(200);
      expect(younger.body.data).toMatchObject({
        name: '$name',
        heights: [],
        size: { key: '0-3m' },
      });
    });

    it.each([
      { birthday: day(-2) },
      { birthday: '2026-02-31' },
      { birthday: '1990-01-01' },
      { birthday: '20-04-2026' },
      { birthday: undefined },
      { name: '  ' },
      { name: 'x'.repeat(31) },
      { heightCm: 300 },
    ])('refuses %o', async (bad) => {
      await add(bad).expect(400);
      expect(await list()).toEqual([]);
    });

    it('ten children at most', async () => {
      for (let i = 0; i < 10; i++) await add().expect(201);
      const res = await add().expect(409);
      expect(res.body.code).toBe('TOO_MANY_CHILDREN');
    });

    it('she deletes one, and the account takes the others with it', async () => {
      const { id } = (await add().expect(201)).body.data;
      await add({ name: 'ليلى' }).expect(201);
      const remove = () =>
        t.http().delete(`/children/${id}`).set(bearer(token));
      await remove().expect(200);
      await remove().expect(404);
      expect(await list()).toHaveLength(1);

      const user = (await rows().findOne()).user;
      await t
        .http()
        .delete(`/users/${String(user)}`)
        .set(bearer(await t.loginAsAdmin()))
        .expect(200);
      expect(await rows().countDocuments()).toBe(0);
    });
  });
});
