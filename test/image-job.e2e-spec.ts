import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Job } from 'bullmq';
import sharp from 'sharp';
import { FILE_STORAGE, FileStorage } from '../src/files/file-storage';
import { ImageProcessor } from '../src/uploads/image.processor';
import { drainQueues } from './utils/jobs';
import { bearer } from './utils/users';
import { createTestApp, TestContext } from './utils/test-app';

const fixture = (name: string) =>
  readFileSync(join(__dirname, 'fixtures', name));

/**
 * Phase 7, Step 4: the whole flow, with the real worker and the real MinIO:
 * ask for a link → PUT → complete → the job checks the file and makes the
 * WebP sizes → ready (or rejected).
 */
describe('The image job (e2e)', () => {
  let t: TestContext;
  let storage: FileStorage;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp(); // role "all": this process runs the jobs
    storage = t.app.get<FileStorage>(FILE_STORAGE);
  });
  beforeEach(async () => {
    await t.resetDb();
    admin = await t.loginAsAdmin();
  });
  afterAll(() => t.close());

  /** The app's side of the flow, then waits for the worker. */
  async function upload(file: string, contentType = 'image/jpeg') {
    const body = fixture(file);
    const link = await t
      .http()
      .post('/admin/uploads')
      .set(bearer(admin))
      .send({ purpose: 'product-image', contentType, size: body.length })
      .expect(201);
    const { id, uploadUrl, headers } = link.body.data;
    const put = await fetch(uploadUrl, {
      method: 'PUT',
      body: new Uint8Array(body),
      headers,
    });
    expect(put.status).toBe(200);
    await t
      .http()
      .post(`/admin/uploads/${id}/complete`)
      .set(bearer(admin))
      .expect(202);
    await drainQueues(t.app, 20_000);
    const res = await t
      .http()
      .get(`/admin/uploads/${id}`)
      .set(bearer(admin))
      .expect(200);
    return { id: id as string, view: res.body.data };
  }

  const sizeKeys = (id: string) =>
    [200, 600, 1200].map((w) => `images/${id}/${w}.webp`);

  it('a JPEG → ready: 3 public WebP files, long cache, original deleted', async () => {
    const { id, view } = await upload('photo.jpg');
    expect(view).toMatchObject({ status: 'ready', width: 1600, height: 1200 });
    expect(view.images).toEqual({
      small: `http://localhost:9000/ecommerce-test/images/${id}/200.webp`,
      medium: `http://localhost:9000/ecommerce-test/images/${id}/600.webp`,
      large: `http://localhost:9000/ecommerce-test/images/${id}/1200.webp`,
    });

    for (const key of sizeKeys(id)) {
      await expect(storage.head(key)).resolves.toEqual({
        size: expect.any(Number),
        contentType: 'image/webp',
        cacheControl: 'public, max-age=31536000, immutable',
      });
    }
    const large = await storage.read(`images/${id}/1200.webp`, 5_000_000);
    expect((await sharp(large).metadata()).width).toBeLessThanOrEqual(1200);
    // The original (maybe with EXIF) is not kept.
    await expect(storage.head(`incoming/${id}`)).resolves.toBeNull();
  });

  it('a text file declared image/jpeg → rejected, nothing public written', async () => {
    const { id, view } = await upload('not-an-image.jpg');
    expect(view).toMatchObject({
      status: 'rejected',
      rejectedReason: 'not an image',
      images: null,
    });
    for (const key of [...sizeKeys(id), `incoming/${id}`]) {
      await expect(storage.head(key)).resolves.toBeNull();
    }
  });

  it('an SVG declared image/png → rejected (type not allowed)', async () => {
    const { view } = await upload('drawing.svg', 'image/png');
    expect(view).toMatchObject({
      status: 'rejected',
      rejectedReason: 'image type not allowed: svg',
    });
  });

  it('the bomb → rejected: too many pixels, and the worker still works after it', async () => {
    const bomb = await upload('bomb.png', 'image/png');
    expect(bomb.view).toMatchObject({
      status: 'rejected',
      rejectedReason: 'too many pixels',
    });
    const next = await upload('photo.jpg');
    expect(next.view.status).toBe('ready');
  });

  it('a photo with GPS → the public files have no EXIF', async () => {
    const { id } = await upload('gps.jpg');
    for (const key of sizeKeys(id)) {
      const file = await storage.read(key, 5_000_000);
      expect((await sharp(file).metadata()).exif).toBeUndefined();
      expect(file.toString('latin1')).not.toContain('TestPhone');
    }
  });

  it('a sideways photo → upright (portrait) copies', async () => {
    const { id, view } = await upload('sideways.jpg');
    expect(view).toMatchObject({ width: 800, height: 1200 });
    const small = await storage.read(`images/${id}/200.webp`, 1_000_000);
    const meta = await sharp(small).metadata();
    expect(meta.width < meta.height).toBe(true);
  });

  describe('safe to run twice (a job can be retried after a crash)', () => {
    const run = (uploadId: string) =>
      t.app.get(ImageProcessor).process({ data: { uploadId } } as Job);

    it('again after ready → same result, no error', async () => {
      const { id } = await upload('photo.jpg');
      const before = await t.getModel<any>('Upload').findById(id).lean();
      await expect(run(id)).resolves.toBeUndefined();
      const after = await t.getModel<any>('Upload').findById(id).lean();
      expect(after).toMatchObject({
        status: 'ready',
        sizes: before.sizes,
        width: before.width,
        updatedAt: before.updatedAt, // nothing was written again
      });
      for (const key of sizeKeys(id)) {
        await expect(storage.head(key)).resolves.not.toBeNull();
      }
    });

    it('crashed after writing the sizes but before "ready" → the retry finishes it', async () => {
      const { id } = await upload('photo.jpg');
      // Put the world back to "processing, original still there".
      await storage.write(
        `incoming/${id}`,
        fixture('photo.jpg'),
        'image/jpeg',
        'no-store',
      );
      await t
        .getModel('Upload')
        .updateOne({ _id: id }, { status: 'processing', sizes: null });
      await run(id);
      const after = await t.getModel<any>('Upload').findById(id).lean();
      expect(after.status).toBe('ready');
      await expect(storage.head(`incoming/${id}`)).resolves.toBeNull();
    });

    it('the upload is still pending (complete crashed half way) → the job fails, to be retried', async () => {
      const link = await t
        .http()
        .post('/admin/uploads')
        .set(bearer(admin))
        .send({ purpose: 'product-image', contentType: 'image/jpeg', size: 5 })
        .expect(201);
      await expect(run(link.body.data.id)).rejects.toThrow('not processing');
    });

    it('an unknown upload (deleted) → nothing to do', async () => {
      await expect(run('6b21a0c4e5f6a7b8c9d0e1f2')).resolves.toBeUndefined();
    });
  });
});
