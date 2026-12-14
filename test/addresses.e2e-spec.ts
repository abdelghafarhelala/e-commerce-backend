import { createTestApp, TestContext } from './utils/test-app';
import { bearer, registerShopper, validAddress } from './utils/users';

/** Phase 3, Step 1: address book with exactly one default per user. */
describe('Addresses (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(() => t.resetDb());
  afterAll(() => t.close());

  const create = (token: string, body = validAddress()) =>
    t.http().post('/addresses').set(bearer(token)).send(body);

  it('requires login', async () => {
    await t.http().get('/addresses').expect(401);
  });

  it('the first address becomes the default automatically', async () => {
    const { token } = await registerShopper(t);
    const res = await create(token).expect(201);
    expect(res.body.data.isDefault).toBe(true);
    const second = await create(token).expect(201);
    expect(second.body.data.isDefault).toBe(false);
  });

  it('validates phone and governorate', async () => {
    const { token } = await registerShopper(t);
    await create(token, validAddress({ phone: '12345' })).expect(400);
    await create(token, validAddress({ governorate: 'atlantis' })).expect(400);
    await create(token, validAddress({ phone: '+201112345678' })).expect(201);
  });

  it('switching the default leaves exactly one default', async () => {
    const { token } = await registerShopper(t);
    await create(token).expect(201);
    const b = await create(token).expect(201);
    await t
      .http()
      .post(`/addresses/${b.body.data.id}/default`)
      .set(bearer(token))
      .expect(200);

    const list = await t
      .http()
      .get('/addresses')
      .set(bearer(token))
      .expect(200);
    const defaults = list.body.data.filter((a: any) => a.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0].id).toBe(b.body.data.id);
  });

  it('10 parallel "make default" requests still leave exactly one default', async () => {
    const { token } = await registerShopper(t);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push((await create(token).expect(201)).body.data.id);
    }
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        t
          .http()
          .post(`/addresses/${ids[i % ids.length]}/default`)
          .set(bearer(token)),
      ),
    );
    const list = await t
      .http()
      .get('/addresses')
      .set(bearer(token))
      .expect(200);
    expect(list.body.data.filter((a: any) => a.isDefault)).toHaveLength(1);
  });

  it('the database itself refuses a second default (partial unique index)', async () => {
    const { token, userId } = await registerShopper(t);
    await create(token).expect(201);
    const addresses = t.getModel('Address');
    await expect(
      addresses.create({ ...validAddress(), user: userId, isDefault: true }),
    ).rejects.toThrow(/E11000/);
  });

  it('caps an address book at 10 addresses', async () => {
    const { token } = await registerShopper(t);
    for (let i = 0; i < 10; i++) {
      await create(token).expect(201);
    }
    const res = await create(token).expect(400);
    expect(res.body.message).toMatch(/10/);
  });

  it("another user's address is a 404 for read, update, delete and default", async () => {
    const a = await registerShopper(t);
    const b = await registerShopper(t);
    const id = (await create(a.token).expect(201)).body.data.id as string;

    await t
      .http()
      .patch(`/addresses/${id}`)
      .set(bearer(b.token))
      .send({ city: 'X' })
      .expect(404);
    await t.http().delete(`/addresses/${id}`).set(bearer(b.token)).expect(404);
    await t
      .http()
      .post(`/addresses/${id}/default`)
      .set(bearer(b.token))
      .expect(404);
    const list = await t
      .http()
      .get('/addresses')
      .set(bearer(b.token))
      .expect(200);
    expect(list.body.data).toHaveLength(0);

    // A's address is untouched.
    const mine = await t
      .http()
      .get('/addresses')
      .set(bearer(a.token))
      .expect(200);
    expect(mine.body.data[0].city).toBe('Nasr City');
  });

  it('owner can update and delete', async () => {
    const { token } = await registerShopper(t);
    const id = (await create(token).expect(201)).body.data.id as string;
    const res = await t
      .http()
      .patch(`/addresses/${id}`)
      .set(bearer(token))
      .send({ city: 'Heliopolis' })
      .expect(200);
    expect(res.body.data.city).toBe('Heliopolis');
    await t.http().delete(`/addresses/${id}`).set(bearer(token)).expect(200);
    const list = await t
      .http()
      .get('/addresses')
      .set(bearer(token))
      .expect(200);
    expect(list.body.data).toHaveLength(0);
  });
});
