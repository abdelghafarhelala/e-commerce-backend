import { Types } from 'mongoose';
import { UploadsService } from '../src/uploads/uploads.service';
import { UploadStatus } from '../src/uploads/upload-state';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Phase 7, Step 1: the `uploads` collection. The state machine is enforced
 * by the DATABASE update itself (the "from" statuses are in the filter),
 * so two processes can't both move the same upload.
 */
describe('Uploads data model (e2e)', () => {
  let t: TestContext;
  let uploads: UploadsService;
  const admin = new Types.ObjectId();

  beforeAll(async () => {
    t = await createTestApp();
    uploads = t.app.get(UploadsService);
  });
  beforeEach(() => t.resetDb());
  afterAll(() => t.close());

  const newUpload = () =>
    t.getModel<any>('Upload').create({
      purpose: 'product-image',
      uploadedBy: admin,
      declaredType: 'image/jpeg',
      declaredSize: 2_345_678,
    });

  it('a new upload starts pending, unused, with nothing processed yet', async () => {
    const u = await newUpload();
    expect(u.toObject()).toMatchObject({
      status: 'pending',
      sizes: null,
      width: null,
      height: null,
      attachedTo: null,
      rejectedReason: null,
      orphanedAt: null,
    });
    expect(u.createdAt).toBeInstanceOf(Date);
  });

  it('refuses an unknown purpose or status', async () => {
    const Upload = t.getModel<any>('Upload');
    await expect(
      Upload.create({
        purpose: 'avatar',
        uploadedBy: admin,
        declaredType: 'image/jpeg',
        declaredSize: 1,
      }),
    ).rejects.toThrow();
    const u = await newUpload();
    u.status = 'done';
    await expect(u.save()).rejects.toThrow();
  });

  it('JSON shows the id and the public fields only', async () => {
    const json = (await newUpload()).toJSON();
    expect(json.id).toEqual(expect.any(String));
    expect(json).not.toHaveProperty('__v');
  });

  it('moves along an allowed path and saves the extra fields', async () => {
    const u = await newUpload();
    const processing = await uploads.move(u._id, UploadStatus.Processing);
    expect(processing?.status).toBe('processing');

    const sizes = {
      small: 'images/x/200.webp',
      medium: 'images/x/600.webp',
      large: 'images/x/1200.webp',
    };
    const ready = await uploads.move(u._id, UploadStatus.Ready, {
      sizes,
      width: 1200,
      height: 1600,
    });
    expect(ready?.toObject()).toMatchObject({
      status: 'ready',
      sizes,
      width: 1200,
      height: 1600,
    });
  });

  it('pending → ready directly is refused, and nothing changes', async () => {
    const u = await newUpload();
    const moved = await uploads.move(u._id, UploadStatus.Ready, {
      width: 1,
    });
    expect(moved).toBeNull();
    const fresh = await t.getModel<any>('Upload').findById(u._id).lean();
    expect(fresh).toMatchObject({ status: 'pending', width: null });
  });

  it('two processes moving the same upload at once: only one wins', async () => {
    const u = await newUpload();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        uploads.move(u._id, UploadStatus.Processing),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('a final status never moves again', async () => {
    const u = await newUpload();
    await uploads.move(u._id, UploadStatus.Expired);
    await expect(
      uploads.move(u._id, UploadStatus.Processing),
    ).resolves.toBeNull();
  });
});
