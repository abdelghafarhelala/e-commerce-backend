import { Types } from 'mongoose';
import { FakeFileStorage } from '../src/files/fake-file-storage';
import { FILE_STORAGE, FileStorage } from '../src/files/file-storage';
import { IMAGES_QUEUE } from '../src/jobs/queues';
import { Role } from '../src/users/enums/role.enum';
import { queueOf } from './utils/jobs';
import { bearer } from './utils/users';
import { createTestApp, TestContext } from './utils/test-app';

const jpegBytes = (size: number) => {
  const body = Buffer.alloc(size, 0x20);
  body.set([0xff, 0xd8, 0xff, 0xe0]);
  return body;
};

/**
 * Phase 7, Step 3: "upload finished". The server never trusts the app:
 * it asks the storage itself whether the file is there.
 */
describe('POST /admin/uploads/:id/complete (e2e)', () => {
  let t: TestContext;
  let storage: FileStorage;
  let admin: string;

  beforeAll(async () => {
    // API role: jobs are added but never run here (the job is Step 4),
    // so we can count them.
    t = await createTestApp({ role: 'api' });
    storage = t.app.get<FileStorage>(FILE_STORAGE);
  });
  beforeEach(async () => {
    await t.resetDb();
    admin = await t.loginAsAdmin();
  });
  afterAll(() => t.close());

  const images = () => queueOf(t.app, IMAGES_QUEUE);

  /** Steps 1 and 2 of the flow: ask for a link, PUT the file. */
  async function uploadFile(
    token = admin,
    { size = 1000, send = true } = {},
  ): Promise<string> {
    const res = await t
      .http()
      .post('/admin/uploads')
      .set(bearer(token))
      .send({ purpose: 'product-image', contentType: 'image/jpeg', size })
      .expect(201);
    const { id, uploadUrl, headers } = res.body.data;
    if (send) {
      const put = await fetch(uploadUrl, {
        method: 'PUT',
        body: new Uint8Array(jpegBytes(size)),
        headers,
      });
      expect(put.status).toBe(200);
    }
    return id as string;
  }

  const complete = (id: string, token = admin) =>
    t.http().post(`/admin/uploads/${id}/complete`).set(bearer(token));

  async function otherAdmin(): Promise<string> {
    const email = `admin2_${Date.now()}@test.com`;
    await t.getModel<any>('User').create({
      email,
      password: 'Admin12345',
      name: 'Admin 2',
      phone: '+201000000002',
      gender: 'male',
      role: Role.Admin,
    });
    const res = await t
      .http()
      .post('/auth/login')
      .send({ email, password: 'Admin12345' })
      .expect(200);
    return res.body.data.accessToken as string;
  }

  it('after the upload: 202 processing, the status is saved, one job is queued', async () => {
    const id = await uploadFile();
    const res = await complete(id).expect(202);
    expect(res.body.data).toEqual({ id, status: 'processing' });

    const upload = await t.getModel<any>('Upload').findById(id).lean();
    expect(upload.status).toBe('processing');

    const jobs = await images().getJobs(['waiting', 'delayed', 'active']);
    expect(jobs.map((j) => j.data)).toEqual([{ uploadId: id }]);
  });

  it('before the file is uploaded → 409 UPLOAD_NOT_FOUND, still pending, no job', async () => {
    const id = await uploadFile(admin, { send: false });
    const res = await complete(id).expect(409);
    expect(res.body.code).toBe('UPLOAD_NOT_FOUND');

    const upload = await t.getModel<any>('Upload').findById(id).lean();
    expect(upload.status).toBe('pending');
    await expect(images().count()).resolves.toBe(0);
  });

  it('a file of another size than declared → 409 UPLOAD_NOT_FOUND', async () => {
    const id = await uploadFile(admin, { send: false });
    // Pretend something else ended up under that key (only our server can).
    await storage.write(
      `incoming/${id}`,
      jpegBytes(10),
      'image/jpeg',
      'no-store',
    );
    const res = await complete(id).expect(409);
    expect(res.body.code).toBe('UPLOAD_NOT_FOUND');
  });

  it("another admin's upload → 404 (we don't even say it exists)", async () => {
    const id = await uploadFile();
    const res = await complete(id, await otherAdmin()).expect(404);
    expect(res.body.message).toBe('Upload not found');
  });

  it('an unknown or malformed id → 404', async () => {
    await complete(new Types.ObjectId().toString()).expect(404);
    await complete('not-an-id').expect(404);
  });

  it('called twice → the same answer, and only ONE job', async () => {
    const id = await uploadFile();
    const first = await complete(id).expect(202);
    const second = await complete(id).expect(202);
    expect(second.body.data).toEqual(first.body.data);
    await expect(images().count()).resolves.toBe(1);
  });

  it('called 5 times at the same moment → still only ONE job', async () => {
    const id = await uploadFile();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => complete(id)),
    );
    expect(results.map((r) => r.status)).toEqual([202, 202, 202, 202, 202]);
    await expect(images().count()).resolves.toBe(1);
  });

  it('a finished upload answers its current status (ready, rejected)', async () => {
    const id = await uploadFile();
    await complete(id).expect(202);
    await t
      .getModel('Upload')
      .updateOne(
        { _id: id },
        { status: 'rejected', rejectedReason: 'not an image' },
      );
    const res = await complete(id).expect(202);
    expect(res.body.data).toEqual({
      id,
      status: 'rejected',
      rejectedReason: 'not an image',
    });
  });

  it('an expired upload → 409 UPLOAD_EXPIRED (ask for a new link)', async () => {
    const id = await uploadFile();
    await t.getModel('Upload').updateOne({ _id: id }, { status: 'expired' });
    const res = await complete(id).expect(409);
    expect(res.body.code).toBe('UPLOAD_EXPIRED');
  });

  it('shoppers cannot call it', async () => {
    const id = await uploadFile();
    await t.http().post(`/admin/uploads/${id}/complete`).expect(401);
  });

  describe('GET /admin/uploads/:id (the app polls this)', () => {
    it('shows the status to its owner, and 404 to anyone else', async () => {
      const id = await uploadFile();
      const res = await t
        .http()
        .get(`/admin/uploads/${id}`)
        .set(bearer(admin))
        .expect(200);
      expect(res.body.data).toMatchObject({
        id,
        purpose: 'product-image',
        status: 'pending',
        width: null,
        height: null,
        rejectedReason: null,
        images: null,
      });
      expect(res.body.data).not.toHaveProperty('uploadedBy');

      await t
        .http()
        .get(`/admin/uploads/${id}`)
        .set(bearer(await otherAdmin()))
        .expect(404);
    });
  });
});

describe('complete when the storage is down (e2e)', () => {
  let t: TestContext;
  const fake = new FakeFileStorage();

  beforeAll(async () => {
    t = await createTestApp({
      role: 'api',
      override: (b) => b.overrideProvider(FILE_STORAGE).useValue(fake),
    });
  });
  afterAll(() => t.close());

  it('→ 503 STORAGE_UNAVAILABLE, the upload stays pending, and a retry works', async () => {
    await t.resetDb();
    const admin = await t.loginAsAdmin();
    const res = await t
      .http()
      .post('/admin/uploads')
      .set(bearer(admin))
      .send({ purpose: 'product-image', contentType: 'image/jpeg', size: 10 })
      .expect(201);
    const id = res.body.data.id as string;
    await fake.write(`incoming/${id}`, jpegBytes(10), 'image/jpeg', '');

    fake.failNext(1);
    const down = await t
      .http()
      .post(`/admin/uploads/${id}/complete`)
      .set(bearer(admin))
      .expect(503);
    expect(down.body.code).toBe('STORAGE_UNAVAILABLE');
    const upload = await t.getModel<any>('Upload').findById(id).lean();
    expect(upload.status).toBe('pending');

    // The storage is back: the app simply tries again.
    await t
      .http()
      .post(`/admin/uploads/${id}/complete`)
      .set(bearer(admin))
      .expect(202);
  });
});
