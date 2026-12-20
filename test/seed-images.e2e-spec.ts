import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import { seedSampleImages } from '../src/database/seed-images';
import { imageUrls } from './utils/storage';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Phase 7, Step 8: the seed makes its sample pictures through the SAME
 * path as an admin's upload (sharp → 3 WebP sizes → FileStorage), so dev
 * data looks like production data. No download: the pictures are drawn
 * locally, so the seed works offline and gives everyone the same files.
 */
describe('Seed sample images (e2e)', () => {
  let t: TestContext;
  const uploadedBy = new Types.ObjectId();

  beforeAll(async () => {
    t = await createTestApp({ role: 'api' });
  });
  beforeEach(() => t.resetDb());
  afterAll(() => t.close());

  const run = () =>
    seedSampleImages(t.app, {
      purpose: 'product-image',
      count: 3,
      uploadedBy,
    });

  it('makes ready uploads whose 3 sizes really download (public, WebP)', async () => {
    const images = await run();
    expect(images).toHaveLength(3);
    for (const { id, item } of images) {
      expect(item).toMatchObject({ ...imageUrls(id), width: 1200 });
      const upload = await t.getModel<any>('Upload').findById(id).lean();
      expect(upload).toMatchObject({
        status: 'ready',
        purpose: 'product-image',
        attachedTo: null,
      });
      for (const url of Object.values(imageUrls(id))) {
        const res = await fetch(url);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('image/webp');
      }
    }
  });

  it('the pictures are different from each other', async () => {
    const images = await run();
    const hashes = await Promise.all(
      images.map(async ({ id }) =>
        createHash('sha1')
          .update(
            Buffer.from(await (await fetch(imageUrls(id).small)).arrayBuffer()),
          )
          .digest('hex'),
      ),
    );
    expect(new Set(hashes).size).toBe(3);
  });

  it('run twice → the same ids and the same number of uploads (no garbage)', async () => {
    const first = await run();
    const second = await run();
    expect(second.map((i) => i.id)).toEqual(first.map((i) => i.id));
    await expect(t.getModel('Upload').countDocuments()).resolves.toBe(3);
  });

  it('product and category pictures get different ids', async () => {
    const products = await run();
    const categories = await seedSampleImages(t.app, {
      purpose: 'category-image',
      count: 3,
      uploadedBy,
    });
    const ids = new Set([...products, ...categories].map((i) => i.id));
    expect(ids.size).toBe(6);
  });
});
