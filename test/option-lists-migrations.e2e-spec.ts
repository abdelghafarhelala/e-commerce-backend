import { getConnectionToken } from '@nestjs/mongoose';
import type { Db } from 'mongodb';
import { Connection, Types } from 'mongoose';
import { STARTER_LISTS } from '../src/attributes/starter-lists';
import { migration as addLists } from '../src/database/migrations/2026-12-23-add-size-and-color-lists';
import { migration as fillKeys } from '../src/database/migrations/2026-12-23-fill-variant-size-and-color';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * The website, Step 1, "expand, fill, contract": the fill. Typed sizes and
 * colors find their listed value; the others are counted, never guessed.
 */
describe('Migrations: the lists, and the variants that use them (e2e)', () => {
  let t: TestContext;
  let db: Db;

  beforeAll(async () => {
    t = await createTestApp();
    db = t.app.get<Connection>(getConnectionToken()).db!;
  });
  beforeEach(() => t.resetDb());
  afterAll(() => t.close());

  const run = async (migration: typeof addLists) => {
    const lines: string[] = [];
    await migration.up({ db, log: (line) => lines.push(line) });
    return lines.join('\n');
  };
  const attributes = () =>
    db.collection('attributes').find().sort({ slug: 1 }).toArray();
  const everything = async () =>
    JSON.stringify([
      await attributes(),
      await db.collection('product_variants').find().sort({ _id: 1 }).toArray(),
    ]);

  describe('add-size-and-color-lists', () => {
    it('gives the attributes you have their list, and keeps their id and name', async () => {
      // As they were before Step 1: no kind, no values.
      const size = new Types.ObjectId();
      await db.collection('attributes').insertMany([
        { _id: size, name: 'المقاس', slug: 'size' },
        { name: 'color', slug: 'shade' }, // found by its name
        { name: 'Material', slug: 'material' },
      ]);
      await run(addLists);

      const [material, shade, sizes] = await attributes();
      expect(sizes).toMatchObject({ _id: size, name: 'المقاس', kind: 'size' });
      expect(sizes.values).toHaveLength(STARTER_LISTS.size.values.length);
      expect(shade).toMatchObject({ slug: 'shade', kind: 'color' });
      expect(material).not.toHaveProperty('kind');
      // No supplier's chart yet: empty, not invented.
      const admin = await t.loginAsAdmin();
      const res = await t
        .http()
        .get(`/attributes/${String(size)}`)
        .set(bearer(admin))
        .expect(200);
      expect(res.body.data.values[0].minHeightCm).toBeNull();
    });

    it('makes them in an empty database, and the app can change them', async () => {
      await run(addLists);
      const [color, size] = await attributes();
      expect([color.kind, size.kind]).toEqual(['color', 'size']);
      const admin = await t.loginAsAdmin();
      await t
        .http()
        .patch(`/attributes/${String(size._id)}/values/6-9m`)
        .set(bearer(admin))
        .send({ minHeightCm: 68, maxHeightCm: 74 })
        .expect(200);
    });

    it('a second run changes nothing: what the shop changed stays', async () => {
      await run(addLists);
      await db
        .collection<{ values: { key: string }[] }>('attributes')
        .updateOne({ kind: 'color' }, { $pull: { values: { key: 'mint' } } });
      const before = await everything();
      expect(await run(addLists)).toContain('already there');
      expect(await everything()).toBe(before);
    });
  });

  describe('fill-variant-size-and-color', () => {
    const variants = () => db.collection('product_variants');
    const add = (...options: (Record<string, string> | undefined)[]) =>
      variants().insertMany(
        options.map((one, i) => ({
          sku: `V${i}-${new Types.ObjectId().toString()}`,
          options: one,
        })),
      );
    const keys = async () =>
      (await variants().find().sort({ _id: 1 }).toArray()).map((v) => [
        v.sizeKey ?? null,
        v.colorKey ?? null,
      ]);

    it('fills what is exactly a listed value, keeps the text, and counts the rest', async () => {
      await run(addLists);
      await add(
        { size: '6-9 months', color: 'blue' },
        { size: '6-9 شهور', color: 'BLUE ' },
        { size: 'XL', color: 'لبني' },
        { size: 'XL', color: 'grau' },
        {},
        undefined,
      );
      const log = await run(fillKeys);
      expect(await keys()).toEqual([
        ['6-9m', 'blue'],
        ['6-9m', 'blue'],
        [null, 'light-blue'],
        [null, null],
        [null, null],
        [null, null],
      ]);
      expect(log).toContain('size: 2 filled, 2 not in the list');
      expect(log).toContain('"XL": 2');
      expect(log).toContain('color: 3 filled, 1 not in the list');
      expect(log).toContain('"grau": 1');
      const texts = await variants().find().sort({ _id: 1 }).toArray();
      expect(texts[1].options).toEqual({ size: '6-9 شهور', color: 'BLUE ' });
      expect(texts[2].options).toEqual({ size: 'XL', color: 'لبني' });
    });

    it('a second run changes nothing; after the size joins the list, it is filled', async () => {
      await run(addLists);
      await add({ size: '6-9 months' }, { size: '7-8 years' });
      await run(fillKeys);
      const before = await everything();
      expect(await run(fillKeys)).toContain('size: 0 filled');
      expect(await everything()).toBe(before);

      const admin = await t.loginAsAdmin();
      const { _id } = (await attributes()).find((a) => a.kind === 'size')!;
      await t
        .http()
        .post(`/attributes/${String(_id)}/values`)
        .set(bearer(admin))
        .send({ name: '7-8 years', nameAr: '7-8 سنين', ageGroup: '3-7y' })
        .expect(201);
      expect(await run(fillKeys)).toContain('size: 1 filled, 0 not');
      expect(await keys()).toEqual([
        ['6-9m', null],
        ['7-8-years', null],
      ]);
    });

    it('never touches a size that somebody already picked', async () => {
      await run(addLists);
      await variants().insertOne({
        sku: 'PICKED',
        options: { size: '6-9 months' },
        sizeKey: '2-3y',
      });
      await run(fillKeys);
      expect(await keys()).toEqual([['2-3y', null]]);
    });

    it('works in batches: more variants than one batch', async () => {
      await run(addLists);
      await add(
        ...Array.from({ length: 2500 }, (_, i) => ({
          size: i % 2 ? '6-9 months' : 'XL',
        })),
      );
      expect(await run(fillKeys)).toContain(
        'size: 1250 filled, 1250 not in the list',
      );
      expect(await variants().countDocuments({ sizeKey: '6-9m' })).toBe(1250);
    });
  });
});
