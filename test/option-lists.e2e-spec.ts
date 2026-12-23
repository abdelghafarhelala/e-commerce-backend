import { Types } from 'mongoose';
import { useStarterLists } from './utils/lists';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/**
 * The website, Step 1: "Size" and "Color" are attributes that own a LIST.
 * Everything else about attributes is in attributes.e2e-spec.ts.
 */
describe('The lists of sizes and colors (e2e)', () => {
  let t: TestContext;
  let admin: string;
  let ids: { size: string; color: string };

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    admin = await t.loginAsAdmin();
    ids = await useStarterLists(t);
  });
  afterAll(() => t.close());

  const read = async (kind: 'size' | 'color') =>
    (
      await t
        .http()
        .get(`/attributes/${ids[kind]}`)
        .set(bearer(admin))
        .expect(200)
    ).body.data;
  const add = (kind: 'size' | 'color', body: object) =>
    t
      .http()
      .post(`/attributes/${ids[kind]}/values`)
      .set(bearer(admin))
      .send(body);
  const change = (kind: 'size' | 'color', key: string, body: object) =>
    t
      .http()
      .patch(`/attributes/${ids[kind]}/values/${encodeURIComponent(key)}`)
      .set(bearer(admin))
      .send(body);
  const remove = (kind: 'size' | 'color', key: string) =>
    t
      .http()
      .delete(`/attributes/${ids[kind]}/values/${encodeURIComponent(key)}`)
      .set(bearer(admin));
  const keysOf = (attribute: { values: { key: string }[] }) =>
    attribute.values.map(({ key }) => key);

  it('are part of the attribute; a plain attribute has none', async () => {
    const sizes = await read('size');
    expect(sizes).toMatchObject({ slug: 'size', kind: 'size' });
    expect(sizes.values[2]).toEqual({
      key: '6-9m',
      name: '6-9 months',
      nameAr: '6-9 شهور',
      order: 3,
      hex: null,
      ageGroup: '6-12m',
      minHeightCm: null,
      maxHeightCm: null,
    });
    expect((await read('color')).values[0]).toMatchObject({
      key: 'white',
      hex: '#FFFFFF',
      ageGroup: null,
    });

    const plain = await t
      .http()
      .post('/attributes')
      .set(bearer(admin))
      .send({ name: 'Material' })
      .expect(201);
    expect(plain.body.data).toMatchObject({ kind: null, values: [] });
    const res = await t
      .http()
      .post(`/attributes/${plain.body.data.id}/values`)
      .set(bearer(admin))
      .send({ name: 'Cotton', nameAr: 'قطن' })
      .expect(400);
    expect(res.body.code).toBe('ATTRIBUTE_HAS_NO_LIST');
  });

  it('a new color: the key comes from the English name, and it goes last', async () => {
    const res = await add('color', {
      name: ' Sky Blue ',
      nameAr: 'سماوي',
      hex: '#bfe3f7',
    }).expect(201);
    expect(res.body.data.values.at(-1)).toMatchObject({
      key: 'sky-blue',
      name: 'Sky Blue',
      nameAr: 'سماوي',
      hex: '#BFE3F7',
    });
  });

  it('a new size: its age group, its height, and its place', async () => {
    const res = await add('size', {
      key: '7-8y',
      name: '7-8 years',
      nameAr: '7-8 سنين',
      ageGroup: '3-7y',
      minHeightCm: 122,
      maxHeightCm: 128,
      order: 0,
    }).expect(201);
    expect(res.body.data.values[0]).toMatchObject({
      key: '7-8y',
      ageGroup: '3-7y',
      minHeightCm: 122,
      maxHeightCm: 128,
    });
  });

  it.each([
    ['color', { name: 'Gold', nameAr: 'دهبي' }], // no hex
    ['color', { name: 'Gold', nameAr: 'دهبي', hex: 'gold' }],
    ['color', { name: 'Gold', hex: '#FFD700' }], // no Arabic
    [
      'color',
      { name: 'Gold', nameAr: 'دهبي', hex: '#FFD700', ageGroup: '1-3y' },
    ],
    ['size', { name: 'Big', nameAr: 'كبير' }], // no age group
    ['size', { name: 'Big', nameAr: 'كبير', ageGroup: '7-9y' }],
    ['size', { name: 'Big', nameAr: 'كبير', ageGroup: '3-7y', hex: '#FFFFFF' }],
    [
      'size',
      {
        name: 'Big',
        nameAr: 'كبير',
        ageGroup: '3-7y',
        minHeightCm: 120,
        maxHeightCm: 110,
      },
    ],
    [
      'size', // half a range
      { name: 'Big', nameAr: 'كبير', ageGroup: '3-7y', minHeightCm: 120 },
    ],
  ] as const)('a wrong %s is a 400: %j', async (kind, body) => {
    const before = await read(kind);
    await add(kind, body).expect(400);
    expect(await read(kind)).toEqual(before);
  });

  it('two values that read the same are refused: "blue" is already "Blue"', async () => {
    for (const body of [
      { name: 'blue', nameAr: 'زي البحر' },
      { name: 'Sea', nameAr: 'ازرق' },
    ]) {
      const res = await add('color', { ...body, hex: '#0000FF' }).expect(409);
      expect(res.body.code).toBe('ATTRIBUTE_VALUE_EXISTS');
      expect(res.body.data).toEqual({ key: 'blue' });
    }
    await change('color', 'red', { name: 'Blue' }).expect(409);
  });

  it('two admins adding at the same moment: both are saved, or one is refused', async () => {
    const [gold, silver] = await Promise.all([
      add('color', { name: 'Gold', nameAr: 'دهبي', hex: '#FFD700' }),
      add('color', { name: 'Silver', nameAr: 'فضي', hex: '#C0C0C0' }),
    ]);
    expect([gold.status, silver.status]).toEqual([201, 201]);
    expect(keysOf(await read('color'))).toEqual(
      expect.arrayContaining(['gold', 'silver']),
    );
    const same = await Promise.all(
      [1, 2].map(() =>
        add('color', { name: 'Teal', nameAr: 'تيل', hex: '#008080' }),
      ),
    );
    expect(same.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('change: the names, the height (from the supplier), the place; never the key', async () => {
    const res = await change('size', '6-9m', {
      key: 'other',
      nameAr: 'من 6 لـ 9 شهور',
      minHeightCm: 68,
      maxHeightCm: 74,
      order: 100,
    }).expect(200);
    expect(res.body.data.values.at(-1)).toMatchObject({
      key: '6-9m',
      name: '6-9 months',
      nameAr: 'من 6 لـ 9 شهور',
      minHeightCm: 68,
      maxHeightCm: 74,
    });
    // Only one end of the range: checked against the saved other end.
    await change('size', '6-9m', { maxHeightCm: 60 }).expect(400);
    const emptied = await change('size', '6-9m', {
      minHeightCm: null,
      maxHeightCm: null,
    }).expect(200);
    expect(emptied.body.data.values.at(-1).minHeightCm).toBeNull();
    const same = await change('size', '6-9m', { name: null, order: null });
    expect(same.body.data.values.at(-1)).toMatchObject({
      name: '6-9 months',
      order: 100,
    });
    const res404 = await change('size', 'nope', { name: 'X' }).expect(404);
    expect(res404.body.message).toContain('nope');
  });

  it('an unused value can be removed; twice is a 404', async () => {
    const res = await remove('color', 'mint').expect(200);
    expect(keysOf(res.body.data)).not.toContain('mint');
    await remove('color', 'mint').expect(404);
  });

  it('a value that a variant uses can not be removed', async () => {
    await t.getModel('ProductVariant').collection.insertMany([
      { sku: 'A', sizeKey: '6-9m' },
      { sku: 'B', sizeKey: '6-9m' },
    ]);
    const res = await remove('size', '6-9m').expect(409);
    expect(res.body).toMatchObject({
      code: 'ATTRIBUTE_VALUE_IN_USE',
      data: { variants: 2, products: 0 },
    });
  });

  it('the attribute itself can be renamed, but not deleted or given another slug', async () => {
    const path = `/attributes/${ids.size}`;
    await t
      .http()
      .patch(path)
      .set(bearer(admin))
      .send({ name: 'Sizes', slug: 'size' })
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
    for (const { body } of answers) expect(body.code).toBe('ATTRIBUTE_IS_LIST');
  });

  it('kind and values can not be sent with the attribute itself', async () => {
    const res = await t
      .http()
      .patch(`/attributes/${ids.color}`)
      .set(bearer(admin))
      .send({ name: 'Colour', kind: 'size', values: [] })
      .expect(200);
    expect(res.body.data.kind).toBe('color');
    expect(res.body.data.values.length).toBeGreaterThan(5);
  });

  it('an unknown or malformed attribute id is a 404', async () => {
    for (const id of [new Types.ObjectId().toString(), 'nope']) {
      await t
        .http()
        .post(`/attributes/${id}/values`)
        .set(bearer(admin))
        .send({ name: 'Gold', nameAr: 'دهبي', hex: '#FFD700' })
        .expect(404);
    }
  });
});
