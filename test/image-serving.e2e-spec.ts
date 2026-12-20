import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FILE_STORAGE, FileStorage } from '../src/files/file-storage';
import { IMAGE_CACHE_CONTROL } from '../src/uploads/image.processor';
import { drainQueues } from './utils/jobs';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

const BUCKET_URL = 'http://localhost:9000/ecommerce-test';

/**
 * Phase 7, Step 6: images/ is public (anyone may READ it, with no token),
 * incoming/ is private (unchecked files are never public). These rules live
 * in the bucket, not in our app: the phone downloads straight from MinIO.
 */
describe('Serving images (e2e)', () => {
  let t: TestContext;
  let storage: FileStorage;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get<FileStorage>(FILE_STORAGE);
    shop = shopHelpers(t);
    await t.resetDb();
    await shop.init();
  });
  afterAll(() => t.close());

  it('the storefront image URLs download with no token: WebP, cached for a year', async () => {
    // The real flow: upload a photo, let the job make the sizes, attach it.
    const photo = readFileSync(join(__dirname, 'fixtures', 'photo.jpg'));
    const link = await t
      .http()
      .post('/admin/uploads')
      .set(shop.admin())
      .send({
        purpose: 'product-image',
        contentType: 'image/jpeg',
        size: photo.length,
      })
      .expect(201);
    const { id, uploadUrl, headers } = link.body.data;
    await fetch(uploadUrl, {
      method: 'PUT',
      body: new Uint8Array(photo),
      headers,
    });
    await t
      .http()
      .post(`/admin/uploads/${id}/complete`)
      .set(shop.admin())
      .expect(202);
    await drainQueues(t.app, 20_000);

    const category = (await t.getModel<any>('Category').findOne())._id;
    const created = await t
      .http()
      .post('/products')
      .set(shop.admin())
      .send({
        name: 'Served Mug',
        category,
        status: 'published',
        price: 1000,
        imageIds: [id],
      })
      .expect(201);
    const page = await t
      .http()
      .get(`/store/products/${created.body.data.slug}`)
      .expect(200);
    const [image] = page.body.data.imageSet;

    for (const url of [image.small, image.medium, image.large]) {
      const res = await fetch(url); // no Authorization, no signature
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/webp');
      expect(res.headers.get('cache-control')).toBe(IMAGE_CACHE_CONTROL);
      expect(IMAGE_CACHE_CONTROL).toBe('public, max-age=31536000, immutable');
    }
  });

  it('an incoming/ file without a signature → 403 (never public)', async () => {
    await storage.write(
      'incoming/serving-test',
      Buffer.from('unchecked bytes'),
      'image/jpeg',
      'no-store',
    );
    const res = await fetch(`${BUCKET_URL}/incoming/serving-test`);
    expect(res.status).toBe(403);
    await storage.delete(['incoming/serving-test']);
  });

  it('anything outside images/ is private too', async () => {
    await storage.write('other/x.webp', Buffer.from('x'), 'image/webp', '');
    expect((await fetch(`${BUCKET_URL}/other/x.webp`)).status).toBe(403);
    await storage.delete(['other/x.webp']);
  });

  it('nobody can list the bucket (or guess file names from it)', async () => {
    expect((await fetch(`${BUCKET_URL}?list-type=2`)).status).toBe(403);
    expect(
      (await fetch(`${BUCKET_URL}?list-type=2&prefix=images/`)).status,
    ).toBe(403);
  });

  it('nobody can WRITE to images/ without a signature', async () => {
    const res = await fetch(`${BUCKET_URL}/images/hacked/600.webp`, {
      method: 'PUT',
      body: 'x',
      headers: { 'Content-Type': 'image/webp' },
    });
    expect(res.status).toBe(403);
  });
});
