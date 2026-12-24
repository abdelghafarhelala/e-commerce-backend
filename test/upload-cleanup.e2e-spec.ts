import { GetBucketLifecycleConfigurationCommand } from '@aws-sdk/client-s3';
import { Job } from 'bullmq';
import { Types } from 'mongoose';
import { MaintenanceProcessor } from '../src/jobs/maintenance.processor';
import { FILE_STORAGE, FileStorage } from '../src/files/file-storage';
import { S3FileStorage } from '../src/files/s3-file-storage';
import { UploadCleanupService } from '../src/uploads/upload-cleanup.service';
import { shopHelpers } from './utils/shop';
import { readyUpload } from './utils/storage';
import { bearer, registerShopper } from './utils/users';
import { createTestApp, TestContext } from './utils/test-app';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/**
 * Phase 7, Step 7: removing files nobody uses, without EVER removing one
 * that is still shown (a product, a variant, a category, an old order).
 * Two steps: mark (orphanedAt), then sweep 7 days later, checking again.
 */
describe('Cleaning up orphan uploads (e2e)', () => {
  let t: TestContext;
  let storage: FileStorage;
  let cleanup: UploadCleanupService;
  let shop: ReturnType<typeof shopHelpers>;
  let category: string;

  beforeAll(async () => {
    t = await createTestApp({ role: 'api' });
    storage = t.app.get<FileStorage>(FILE_STORAGE);
    cleanup = t.app.get(UploadCleanupService);
    shop = shopHelpers(t);
  });
  beforeEach(async () => {
    await t.resetDb();
    await shop.init();
    category = (await t.getModel<any>('Category').findOne())._id.toString();
  });
  afterAll(() => t.close());

  const later = (ms: number) => new Date(Date.now() + ms);
  /** createdAt is read-only in Mongoose: write it on the collection. */
  const makeOlder = (id: string, ms: number) =>
    t
      .getModel('Upload')
      .collection.updateOne(
        { _id: new Types.ObjectId(id) },
        { $set: { createdAt: new Date(Date.now() - ms) } },
      );
  const uploadOf = (id: string) =>
    t.getModel<any>('Upload').findById(id).lean();
  const keysOf = (id: string) => [
    `images/${id}/200.webp`,
    `images/${id}/600.webp`,
    `images/${id}/1200.webp`,
  ];

  /** A ready upload WITH its three real files in MinIO. */
  async function readyWithFiles(purpose = 'product-image') {
    const id = await readyUpload(t.getModel, { purpose });
    for (const key of keysOf(id)) {
      await storage.write(key, Buffer.from('webp'), 'image/webp', 'x');
    }
    return id;
  }
  const filesExist = async (id: string) =>
    (await Promise.all(keysOf(id).map((k) => storage.head(k)))).every(Boolean);

  const productWith = async (imageIds: string[]) =>
    (
      await t
        .http()
        .post('/products')
        .set(shop.admin())
        .send({
          name: `P ${new Types.ObjectId().toString()}`,
          category,
          status: 'published',
          price: 1000,
          stock: 10,
          imageIds,
        })
        .expect(201)
    ).body.data;
  const setImages = (productId: string, imageIds: string[]) =>
    t
      .http()
      .patch(`/products/${productId}`)
      .set(shop.admin())
      .send({ imageIds })
      .expect(200);

  describe('never-finished uploads', () => {
    it('pending for more than 1 day → expired; a fresh one stays pending', async () => {
      const old = await readyUpload(t.getModel, { status: 'pending' });
      await makeOlder(old, 2 * DAY);
      const fresh = await readyUpload(t.getModel, { status: 'pending' });

      const result = await cleanup.run();
      expect(result.expired).toBe(1);
      expect((await uploadOf(old)).status).toBe('expired');
      expect((await uploadOf(fresh)).status).toBe('pending');
    });

    it('the bucket deletes anything in incoming/ after 1 day by itself (lifecycle rule)', async () => {
      const s3 = t.app.get<S3FileStorage>(FILE_STORAGE);
      const { Rules } = await s3.client.send(
        new GetBucketLifecycleConfigurationCommand({ Bucket: s3.bucket }),
      );
      expect(Rules).toEqual([
        expect.objectContaining({
          Status: 'Enabled',
          Filter: expect.objectContaining({ Prefix: 'incoming/' }),
          Expiration: expect.objectContaining({ Days: 1 }),
        }),
      ]);
    });
  });

  describe('mark', () => {
    it('ready but never attached: not before 1 day (the admin may still be typing)', async () => {
      const id = await readyWithFiles();
      await cleanup.run({ now: later(2 * HOUR) });
      expect((await uploadOf(id)).orphanedAt).toBeNull();

      const now = later(2 * DAY);
      const result = await cleanup.run({ now });
      expect(result.marked).toBe(1);
      expect((await uploadOf(id)).orphanedAt).toEqual(now);
    });

    it('an attached image is never marked, however old', async () => {
      const id = await readyWithFiles();
      await productWith([id]);
      await cleanup.run({ now: later(400 * DAY) });
      expect((await uploadOf(id)).orphanedAt).toBeNull();
    });

    it('a freshly removed image is marked, but NOT deleted', async () => {
      const id = await readyWithFiles();
      const p = await productWith([id]);
      await setImages(p.id, []);
      await cleanup.run({ now: later(2 * DAY) });
      expect((await uploadOf(id)).orphanedAt).not.toBeNull();
      await expect(filesExist(id)).resolves.toBe(true);
    });
  });

  describe('sweep', () => {
    it('7 days after being marked: files deleted from MinIO, document deleted', async () => {
      const id = await readyWithFiles();
      await cleanup.run({ now: later(2 * DAY) }); // marked
      await cleanup.run({ now: later(8 * DAY) }); // 6 days later: kept
      await expect(filesExist(id)).resolves.toBe(true);

      const result = await cleanup.run({ now: later(10 * DAY) });
      expect(result.deleted).toBe(1);
      await expect(uploadOf(id)).resolves.toBeNull();
      for (const key of keysOf(id)) {
        await expect(storage.head(key)).resolves.toBeNull();
      }
    });

    it('used again after being marked (re-attached) → never deleted', async () => {
      const id = await readyWithFiles();
      await cleanup.run({ now: later(2 * DAY) });
      expect((await uploadOf(id)).orphanedAt).not.toBeNull();

      await productWith([id]); // the admin used it after all
      expect((await uploadOf(id)).orphanedAt).toBeNull();
      await cleanup.run({ now: later(30 * DAY) });
      await expect(uploadOf(id)).resolves.not.toBeNull();
      await expect(filesExist(id)).resolves.toBe(true);
    });

    it('an image only an ORDER still shows is never marked, never deleted', async () => {
      const id = await readyWithFiles();
      const p = await productWith([id]);
      const s = await shop.shopper();
      await shop.addToCart(s.token, p.variants[0].id);
      await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal: await shop.shownTotal(s.token),
        })
        .expect(201);
      await setImages(p.id, []); // the product doesn't show it any more

      for (const days of [2, 10, 30, 400]) {
        await cleanup.run({ now: later(days * DAY) });
      }
      expect((await uploadOf(id)).orphanedAt).toBeNull();
      await expect(filesExist(id)).resolves.toBe(true);
    });

    it('the same for a banner, both of its pictures', async () => {
      const purpose = 'banner-image';
      const [imageId, wideImageId] = [
        await readyUpload(t.getModel, { purpose }),
        await readyUpload(t.getModel, { purpose }),
      ];
      await t
        .http()
        .post('/admin/banners')
        .set(shop.admin())
        .send({
          place: 'top',
          titleAr: 'عيد',
          titleEn: 'Eid',
          linkTo: 'all',
          imageId,
          wideImageId,
        })
        .expect(201);
      await t.getModel('Upload').updateMany({}, { attachedTo: null });
      const result = await cleanup.run({ now: later(30 * DAY) });
      expect(result.keptInUse).toBe(2);
      expect(await uploadOf(wideImageId)).not.toBeNull();
    });

    it('a document that says "free" but a product still lists it → kept (and logged)', async () => {
      const id = await readyWithFiles();
      await productWith([id]);
      // A bug elsewhere forgot attachedTo: the product's imageIds still win.
      await t.getModel('Upload').updateOne({ _id: id }, { attachedTo: null });
      const result = await cleanup.run({ now: later(30 * DAY) });
      expect(result.keptInUse).toBe(1);
      expect((await uploadOf(id)).orphanedAt).toBeNull();
      await expect(filesExist(id)).resolves.toBe(true);
    });

    it('old rejected and expired documents are deleted after 7 days', async () => {
      const rejected = await readyUpload(t.getModel, { status: 'rejected' });
      const expired = await readyUpload(t.getModel, { status: 'expired' });
      await cleanup.run({ now: later(3 * DAY) });
      await expect(uploadOf(rejected)).resolves.not.toBeNull();
      const result = await cleanup.run({ now: later(8 * DAY) });
      expect(result.forgotten).toBe(2);
      await expect(uploadOf(rejected)).resolves.toBeNull();
      await expect(uploadOf(expired)).resolves.toBeNull();
    });
  });

  it('run twice → the same result (the second run changes nothing)', async () => {
    const id = await readyWithFiles();
    const now = later(2 * DAY);
    const first = await cleanup.run({ now });
    const second = await cleanup.run({ now });
    expect(first.marked).toBe(1);
    expect(second).toMatchObject({ marked: 0, deleted: 0, expired: 0 });
    expect((await uploadOf(id)).orphanedAt).toEqual(now);
  });

  it('dry run: says what it WOULD do, changes nothing', async () => {
    const marked = await readyWithFiles();
    await cleanup.run({ now: later(2 * DAY) });
    const fresh = await readyWithFiles();

    const result = await cleanup.run({ now: later(20 * DAY), dryRun: true });
    expect(result).toMatchObject({ dryRun: true, marked: 1, deleted: 1 });
    await expect(uploadOf(marked)).resolves.not.toBeNull();
    await expect(filesExist(marked)).resolves.toBe(true);
    expect((await uploadOf(fresh)).orphanedAt).toBeNull();
  });

  it('the nightly maintenance job runs it (job "clean-uploads")', async () => {
    const id = await readyWithFiles();
    await makeOlder(id, 2 * DAY);
    const result = await t.app
      .get(MaintenanceProcessor)
      .process({ name: 'clean-uploads', data: {} } as Job);
    expect(result).toMatchObject({ dryRun: false, marked: 1 });
    expect((await uploadOf(id)).orphanedAt).not.toBeNull();
  });

  describe('POST /admin/uploads/cleanup (to look before trusting it)', () => {
    it('admins get the summary; dry run by default', async () => {
      const id = await readyWithFiles();
      await makeOlder(id, 2 * DAY);
      const res = await t
        .http()
        .post('/admin/uploads/cleanup')
        .set(shop.admin())
        .send({})
        .expect(200);
      expect(res.body.data).toMatchObject({ dryRun: true, marked: 1 });
      expect((await uploadOf(id)).orphanedAt).toBeNull();
    });

    it('shoppers → 403', async () => {
      const s = await registerShopper(t);
      await t
        .http()
        .post('/admin/uploads/cleanup')
        .set(bearer(s.token))
        .expect(403);
    });
  });
});
