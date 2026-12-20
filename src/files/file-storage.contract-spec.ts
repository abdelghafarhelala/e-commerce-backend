import { randomUUID } from 'node:crypto';
import {
  FileStorage,
  StoredFileNotFoundError,
  StoredFileTooLargeError,
} from './file-storage';

/**
 * What EVERY FileStorage adapter must do, written once.
 * The fake runs it in the unit tests (src/files/fake-file-storage.spec.ts),
 * the S3 adapter runs it against the real MinIO (test/file-storage.e2e-spec.ts).
 * If both pass the same tests, the fake can stand in for the real one.
 *
 * (Not a *.spec.ts file itself: it only defines tests for others to run.)
 */
export function fileStorageContract(getStorage: () => FileStorage) {
  // Every run gets its own folder, so runs never see each other's files.
  const folder = `contract-test/${randomUUID()}`;
  const key = (name: string) => `${folder}/${name}`;
  const bytes = Buffer.from('hello, storage');
  const written: string[] = [];

  async function put(name: string, body = bytes) {
    await getStorage().write(
      key(name),
      body,
      'image/webp',
      'public, max-age=60',
    );
    written.push(key(name));
  }

  afterAll(async () => {
    await getStorage().delete(written);
  });

  it('presignUpload gives a link for exactly that key', async () => {
    const url = new URL(
      await getStorage().presignUpload(key('up.jpg'), 'image/jpeg', 10, 60),
    );
    expect(url.pathname.endsWith(`/${key('up.jpg')}`)).toBe(true);
  });

  it('write, then head gives the size, type and cache rule', async () => {
    await put('a.webp');
    await expect(getStorage().head(key('a.webp'))).resolves.toEqual({
      size: bytes.length,
      contentType: 'image/webp',
      cacheControl: 'public, max-age=60',
    });
  });

  it('read gives back exactly the same bytes', async () => {
    await put('b.webp');
    const back = await getStorage().read(key('b.webp'), 1000);
    expect(back.equals(bytes)).toBe(true);
  });

  it('read refuses a file bigger than maxBytes (never loads it all)', async () => {
    await put('big.webp', Buffer.alloc(5000, 1));
    await expect(getStorage().read(key('big.webp'), 4999)).rejects.toThrow(
      StoredFileTooLargeError,
    );
    // Exactly the limit is fine.
    await expect(
      getStorage().read(key('big.webp'), 5000),
    ).resolves.toHaveLength(5000);
  });

  it('an empty file is fine: size 0, reads as 0 bytes', async () => {
    await put('empty.webp', Buffer.alloc(0));
    await expect(getStorage().head(key('empty.webp'))).resolves.toMatchObject({
      size: 0,
    });
    await expect(
      getStorage().read(key('empty.webp'), 1000),
    ).resolves.toHaveLength(0);
  });

  it('a missing file: head gives null, read throws "not found"', async () => {
    await expect(getStorage().head(key('nope'))).resolves.toBeNull();
    await expect(getStorage().read(key('nope'), 1000)).rejects.toThrow(
      StoredFileNotFoundError,
    );
  });

  it('writing the same key again replaces the file', async () => {
    await put('c.webp');
    await put('c.webp', Buffer.from('v2'));
    const back = await getStorage().read(key('c.webp'), 1000);
    expect(back.toString()).toBe('v2');
  });

  it('delete removes several files; missing keys and [] are fine', async () => {
    await put('d1.webp');
    await put('d2.webp');
    await getStorage().delete([
      key('d1.webp'),
      key('d2.webp'),
      key('never-existed'),
    ]);
    await expect(getStorage().head(key('d1.webp'))).resolves.toBeNull();
    await expect(getStorage().head(key('d2.webp'))).resolves.toBeNull();
    await expect(getStorage().delete([])).resolves.toBeUndefined();
  });
}
