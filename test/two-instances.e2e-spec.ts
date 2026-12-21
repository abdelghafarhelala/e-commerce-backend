import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Types } from 'mongoose';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { SchedulesService } from '../src/jobs/schedules.service';
import { drainQueues } from './utils/jobs';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

/**
 * Phase 11, Step 5: two copies of the app at once, sharing one MongoDB and
 * one Redis, like two servers behind a load balancer. Each check does
 * something on copy A and looks at it from copy B. If a copy kept anything
 * important in its own memory, B wouldn't know about it.
 */
describe('Two copies of the app (e2e)', () => {
  let a: TestContext;
  let b: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    a = await createTestApp();
    b = await createTestApp();
  });
  beforeEach(async () => {
    await a.resetDb();
    shop = shopHelpers(a);
    await shop.init(); // the admin token works on both: same keys, same database
  });
  afterAll(async () => {
    await a.close();
    await b.close();
  });

  it('rate limits are shared: 5 wrong passwords spread over A and B, and the next try is refused on both', async () => {
    const { email } = await registerShopper(a);
    const wrong = (t: TestContext) =>
      t.http().post('/auth/login').send({ email, password: 'Wrong12345' });

    for (const t of [a, b, a, b, a]) {
      await wrong(t).expect(401);
    }
    await wrong(b).expect(429);
    await wrong(a).expect(429);
  });

  it('the cache is shared: a price changed through B shows at once on A', async () => {
    const p = await shop.product({ price: 10000 });
    const slug = (await a
      .getModel<{ slug: string }>('Product')
      .findById(p.productId)
      .lean())!.slug;
    const page = () => a.http().get(`/store/products/${slug}`).expect(200);

    expect((await page()).body.data.variants[0].price).toBe(10000); // cached on A
    await b
      .http()
      .patch(`/products/${p.productId}/variants/${p.variantId}`)
      .set(shop.admin())
      .send({ price: 12345 })
      .expect(200);
    expect((await page()).body.data.variants[0].price).toBe(12345);
  });

  // "logout" ends one device's session (its refresh token); the short access
  // token then runs out by itself (Phase 8). "logout-all" also revokes the
  // access tokens already out, through a list in Redis: that list is what
  // both copies must share.
  it('"log out everywhere" on A refuses the same access token on B at once', async () => {
    const { token } = await registerShopper(a);
    await b.http().get('/auth/sessions').set(bearer(token)).expect(200);
    await a.http().post('/auth/logout-all').set(bearer(token)).expect(200);
    await b.http().get('/auth/sessions').set(bearer(token)).expect(401);
  });

  it('schedules exist once, however many copies start (no job runs twice)', async () => {
    const queue = a.app.get<Queue>(getQueueToken('maintenance'));
    const wanted = Object.keys(a.app.get(SchedulesService).schedules());

    await a.app.get(SchedulesService).register();
    await b.app.get(SchedulesService).register();
    await a.app.get(SchedulesService).register();

    const keys = (await queue.getJobSchedulers()).map((s) => s.key);
    expect(keys.sort()).toEqual([...wanted].sort());
  });

  it('the same checkout sent to A and B at the same moment makes ONE order', async () => {
    const s = await shop.shopper();
    const p = await shop.product({ price: 10000, stock: 10 });
    await shop.addToCart(s.token, p.variantId, 1);
    const expectedTotal = await shop.shownTotal(s.token);
    const key = new Types.ObjectId().toString();
    const body = {
      addressId: s.addressId,
      expectedTotal,
      paymentMethod: 'cod',
    };
    const send = (t: TestContext) =>
      t
        .http()
        .post('/checkout')
        .set(bearer(s.token))
        .set('Idempotency-Key', key)
        .send(body);

    const results = await Promise.all([send(a), send(b)]);
    for (const res of results) {
      expect([200, 201, 409]).toContain(res.status);
    }
    expect(results.some((res) => res.status === 201)).toBe(true);
    expect(await a.getModel('Order').countDocuments()).toBe(1);
  });

  it('an upload started on A can be finished on B (its state is in MongoDB)', async () => {
    const admin = shop.admin();
    const file = readFileSync(join(__dirname, 'fixtures', 'photo.jpg'));
    const link = await a
      .http()
      .post('/admin/uploads')
      .set(admin)
      .send({
        purpose: 'product-image',
        contentType: 'image/jpeg',
        size: file.length,
      })
      .expect(201);
    const { id, uploadUrl, headers } = link.body.data;
    const put = await fetch(uploadUrl, {
      method: 'PUT',
      body: new Uint8Array(file),
      headers,
    });
    expect(put.status).toBe(200);

    await b.http().post(`/admin/uploads/${id}/complete`).set(admin).expect(202);
    await drainQueues(b.app, 20_000);
    const res = await a
      .http()
      .get(`/admin/uploads/${id}`)
      .set(admin)
      .expect(200);
    expect(res.body.data.status).toBe('ready');
  });
});
