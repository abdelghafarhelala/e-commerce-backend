import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  FileStorage,
  StoredFileInfo,
  StoredFileNotFoundError,
  StoredFileTooLargeError,
} from './file-storage';

export interface S3FileStorageOptions {
  /** Empty = real Amazon S3. Otherwise MinIO, R2, ... */
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
}

/** S3 can delete at most 1,000 files per request. */
const DELETE_BATCH = 1000;

/**
 * The ADAPTER for anything that speaks S3: MinIO (local), Amazon S3, R2.
 * Only this file knows about the AWS library.
 */
export class S3FileStorage implements FileStorage {
  readonly client: S3Client;
  readonly bucket: string;

  constructor(options: S3FileStorageOptions) {
    this.bucket = options.bucket;
    this.client = new S3Client({
      region: options.region,
      endpoint: options.endpoint || undefined,
      // MinIO and R2 want "http://host/bucket/key" (path style). Amazon S3
      // prefers "http://bucket.host/key", the SDK's default.
      forcePathStyle: Boolean(options.endpoint),
      credentials: {
        accessKeyId: options.accessKey,
        secretAccessKey: options.secretKey,
      },
      // Recent SDKs add a checksum to every upload "when supported". In a
      // pre-signed link, that is the checksum of an EMPTY body (we sign
      // before the file exists): Amazon S3 would refuse every real upload.
      // MinIO ignores it, so our tests can't catch this: it's set on purpose.
      // Only add checksums where S3 requires them (e.g. DeleteObjects).
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });
  }

  presignUpload(
    key: string,
    contentType: string,
    size: number,
    expiresInSeconds: number,
    signedAt: Date = new Date(),
  ): Promise<string> {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: size,
      }),
      {
        expiresIn: expiresInSeconds,
        signingDate: signedAt,
        // Signed headers: the phone must send exactly these values, or the
        // signature doesn't match and the storage answers 403. (The SDK
        // signs content-length by default, but NOT content-type.)
        signableHeaders: new Set(['content-type', 'content-length']),
      },
    );
  }

  async head(key: string): Promise<StoredFileInfo | null> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        size: res.ContentLength ?? 0,
        contentType: res.ContentType ?? 'application/octet-stream',
        cacheControl: res.CacheControl,
      };
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  async read(key: string, maxBytes: number): Promise<Buffer> {
    try {
      // Ask for at most maxBytes + 1 bytes: if we get more than maxBytes,
      // the file is too big, and we never downloaded the rest of it.
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: `bytes=0-${maxBytes}`,
        }),
      );
      const body = Buffer.from(await res.Body!.transformToByteArray());
      if (body.length > maxBytes) {
        throw new StoredFileTooLargeError(key, maxBytes);
      }
      return body;
    } catch (error) {
      if (isNotFound(error)) {
        throw new StoredFileNotFoundError(key);
      }
      // A range can't start inside an empty file: S3 answers 416.
      if (
        error instanceof S3ServiceException &&
        error.name === 'InvalidRange'
      ) {
        return Buffer.alloc(0);
      }
      throw error;
    }
  }

  async write(
    key: string,
    body: Buffer,
    contentType: string,
    cacheControl: string,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: cacheControl,
      }),
    );
  }

  async delete(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += DELETE_BATCH) {
      const batch = keys.slice(i, i + DELETE_BATCH);
      const res = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      // One request, many answers: a file can fail while others succeed.
      if (res.Errors?.length) {
        const first = res.Errors[0];
        throw new Error(
          `Could not delete ${res.Errors.length} file(s), first: ${first.Key} (${first.Code})`,
        );
      }
    }
  }
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof S3ServiceException &&
    (error.name === 'NoSuchKey' ||
      error.name === 'NotFound' ||
      error.$metadata.httpStatusCode === 404)
  );
}
