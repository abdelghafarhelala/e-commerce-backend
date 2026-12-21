import { FILE_STORAGE, FileStorage } from '../src/files/file-storage';
import { bearer, registerShopper } from './utils/users';
import { createTestApp, TestContext } from './utils/test-app';

/** A few bytes that start like a JPEG. MinIO doesn't look inside files. */
const jpegBytes = (size: number) => {
  const body = Buffer.alloc(size, 0x20);
  body.set([0xff, 0xd8, 0xff, 0xe0]);
  return body;
};

/** Phase 7, Step 2: asking for permission to upload (the pre-signed link). */
describe('POST /admin/uploads (e2e)', () => {
  let t: TestContext;
  let storage: FileStorage;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get<FileStorage>(FILE_STORAGE);
  });
  beforeEach(async () => {
    await t.resetDb();
    admin = await t.loginAsAdmin();
  });
  afterAll(() => t.close());

  const ask = (body: Record<string, unknown>, token = admin) =>
    t.http().post('/admin/uploads').set(bearer(token)).send(body);

  const valid = {
    purpose: 'product-image',
    contentType: 'image/jpeg',
    size: 1000,
  };

  /** Sends the file to the storage, like the phone does. */
  const put = (url: string, body: Buffer, headers: Record<string, string>) =>
    fetch(url, { method: 'PUT', body: new Uint8Array(body), headers });

  describe('who may ask', () => {
    it('no token → 401', async () => {
      await t.http().post('/admin/uploads').send(valid).expect(401);
    });

    it('a shopper → 403', async () => {
      const shopper = await registerShopper(t);
      await ask(valid, shopper.token).expect(403);
    });
  });

  describe('what we check before giving a link', () => {
    it.each(['image/svg+xml', 'application/pdf', 'image/heic', 'text/html'])(
      '%s → 400 UPLOAD_TYPE_NOT_ALLOWED',
      async (contentType) => {
        const res = await ask({ ...valid, contentType }).expect(400);
        expect(res.body.code).toBe('UPLOAD_TYPE_NOT_ALLOWED');
      },
    );

    it('11 MB → 400 UPLOAD_TOO_LARGE (the limit is 10 MB)', async () => {
      const res = await ask({ ...valid, size: 11 * 1024 * 1024 }).expect(400);
      expect(res.body.code).toBe('UPLOAD_TOO_LARGE');
      // Exactly 10 MB is fine.
      await ask({ ...valid, size: 10 * 1024 * 1024 }).expect(201);
    });

    it.each([0, -5, 1.5, '1000'])('size %p → 400', async (size) => {
      await ask({ ...valid, size }).expect(400);
    });

    it('an unknown purpose → 400', async () => {
      await ask({ ...valid, purpose: 'avatar' }).expect(400);
    });

    it('the app cannot choose the file name: a sent key is ignored', async () => {
      // The global ValidationPipe (whitelist) drops fields the DTO doesn't know.
      const res = await ask({
        ...valid,
        key: '../../products/other.jpg',
      }).expect(201);
      expect(new URL(res.body.data.uploadUrl).pathname).toBe(
        `/ecommerce-test/incoming/${res.body.data.id}`,
      );
    });

    it('nothing is saved when a check fails', async () => {
      await ask({ ...valid, contentType: 'image/svg+xml' }).expect(400);
      await expect(t.getModel('Upload').countDocuments()).resolves.toBe(0);
    });
  });

  describe('the answer', () => {
    it('201 with the link, method, exact headers and expiry; a pending upload is saved', async () => {
      const before = Date.now();
      const res = await ask(valid).expect(201);
      const data = res.body.data;

      expect(data).toEqual({
        id: expect.any(String),
        uploadUrl: expect.any(String),
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '1000' },
        expiresAt: expect.any(String),
      });
      // We chose the name: incoming/<upload id>, in the test bucket.
      expect(new URL(data.uploadUrl).pathname).toBe(
        `/ecommerce-test/incoming/${data.id}`,
      );
      const expiresIn = new Date(data.expiresAt).getTime() - before;
      expect(expiresIn).toBeGreaterThan(4.9 * 60_000);
      expect(expiresIn).toBeLessThanOrEqual(5 * 60_000 + 1000);

      const upload = await t.getModel<any>('Upload').findById(data.id).lean();
      expect(upload).toMatchObject({
        status: 'pending',
        purpose: 'product-image',
        declaredType: 'image/jpeg',
        declaredSize: 1000,
      });
      const me = await t
        .getModel<any>('User')
        .findOne({ email: 'admin@test.com' });
      expect(String(upload.uploadedBy)).toBe(String(me._id));
    });

    it('accepts PNG and WebP, and category images', async () => {
      await ask({ ...valid, contentType: 'image/png' }).expect(201);
      await ask({ ...valid, contentType: 'image/webp' }).expect(201);
      await ask({ ...valid, purpose: 'category-image' }).expect(201);
    });
  });

  describe('the link, against the real MinIO', () => {
    it('really works: the exact file → 200, and the file is there', async () => {
      const { data } = (await ask(valid).expect(201)).body;
      const res = await put(data.uploadUrl, jpegBytes(1000), data.headers);
      expect(res.status).toBe(200);
      await expect(storage.head(`incoming/${data.id}`)).resolves.toMatchObject({
        size: 1000,
        contentType: 'image/jpeg',
      });
    });

    it('refuses a BIGGER file → 403, nothing stored', async () => {
      const { data } = (await ask(valid).expect(201)).body;
      const res = await put(data.uploadUrl, jpegBytes(5000), {
        'Content-Type': 'image/jpeg',
        'Content-Length': '5000',
      });
      expect(res.status).toBe(403);
      await expect(storage.head(`incoming/${data.id}`)).resolves.toBeNull();
    });

    it('refuses a SMALLER file → 403', async () => {
      const { data } = (await ask(valid).expect(201)).body;
      const res = await put(data.uploadUrl, jpegBytes(10), {
        'Content-Type': 'image/jpeg',
        'Content-Length': '10',
      });
      expect(res.status).toBe(403);
    });

    it('refuses another Content-Type → 403', async () => {
      const { data } = (await ask(valid).expect(201)).body;
      const res = await put(data.uploadUrl, jpegBytes(1000), {
        'Content-Type': 'image/svg+xml',
        'Content-Length': '1000',
      });
      expect(res.status).toBe(403);
      await expect(storage.head(`incoming/${data.id}`)).resolves.toBeNull();
    });

    it('refuses another file name (the signature covers the key) → 403', async () => {
      const { data } = (await ask(valid).expect(201)).body;
      const url = data.uploadUrl.replace(
        `incoming/${data.id}`,
        'images/hacked/600.webp',
      );
      const res = await put(url, jpegBytes(1000), data.headers);
      expect(res.status).toBe(403);
    });

    it('refuses an expired link → 403', async () => {
      // Signed a minute ago, valid for 1 second: already expired. (Before
      // Phase 10 the test signed it now and waited 2.1 real seconds.)
      const url = await storage.presignUpload(
        'incoming/expiry-test',
        'image/jpeg',
        1000,
        1,
        new Date(Date.now() - 60_000),
      );
      const res = await put(url, jpegBytes(1000), {
        'Content-Type': 'image/jpeg',
        'Content-Length': '1000',
      });
      expect(res.status).toBe(403);
      // The control: signed at the same moment but valid for 2 minutes, it
      // works. So the 403 above is the expiry, not a broken signature.
      const fresh = await storage.presignUpload(
        'incoming/expiry-test',
        'image/jpeg',
        1000,
        120,
        new Date(Date.now() - 60_000),
      );
      const ok = await put(fresh, jpegBytes(1000), {
        'Content-Type': 'image/jpeg',
        'Content-Length': '1000',
      });
      expect(ok.status).toBe(200);
    });
  });

  it('rate limit: 30 links per minute per admin, then 429', async () => {
    for (let i = 0; i < 30; i++) {
      await ask(valid).expect(201);
    }
    const res = await ask(valid).expect(429);
    expect(res.body.code).toBe('TOO_MANY_REQUESTS');
    await expect(t.getModel('Upload').countDocuments()).resolves.toBe(30);
  });
});
