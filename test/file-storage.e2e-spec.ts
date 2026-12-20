import { ConfigService } from '@nestjs/config';
import { fileStorageContract } from '../src/files/file-storage.contract-spec';
import { FILE_STORAGE, FileStorage } from '../src/files/file-storage';
import { S3FileStorage } from '../src/files/s3-file-storage';
import { assertTestBucket } from './utils/storage';
import { createTestApp, TestContext } from './utils/test-app';

/** Phase 7, Step 0: the S3 adapter against the REAL MinIO (bucket ecommerce-test). */
describe('FileStorage: S3 adapter on MinIO (e2e)', () => {
  let ctx: TestContext;
  let storage: FileStorage;

  beforeAll(async () => {
    ctx = await createTestApp();
    storage = ctx.app.get<FileStorage>(FILE_STORAGE);
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('the app uses the S3 adapter and the test bucket', () => {
    expect(storage).toBeInstanceOf(S3FileStorage);
    expect(ctx.app.get(ConfigService).get('STORAGE_BUCKET')).toBe(
      'ecommerce-test',
    );
  });

  describe('the shared contract', () => {
    fileStorageContract(() => storage);
  });

  describe('the test-bucket guard', () => {
    it('refuses any bucket that does not end in -test', () => {
      expect(() => assertTestBucket('ecommerce')).toThrow(
        'Refusing to run tests against bucket "ecommerce"',
      );
      expect(() => assertTestBucket('ecommerce-testing')).toThrow();
      expect(() => assertTestBucket(undefined)).toThrow();
    });

    it('accepts a -test bucket', () => {
      expect(() => assertTestBucket('ecommerce-test')).not.toThrow();
    });
  });
});
