/**
 * The PORT (Phase 7): what our app needs from ANY file storage, in OUR words.
 * The S3 adapter (S3FileStorage) works with MinIO, Amazon S3 and Cloudflare R2,
 * because they all speak S3. The rest of the app never imports the AWS library.
 *
 * A "key" is a file's full name inside the bucket, like `images/<id>/600.webp`.
 * It looks like a path, but it's just a name.
 */

export const FILE_STORAGE = Symbol('FILE_STORAGE');

export interface StoredFileInfo {
  size: number;
  contentType: string;
  /** How long phones and CDNs may keep it (the Cache-Control header). */
  cacheControl?: string;
}

export interface FileStorage {
  /**
   * A link that allows ONE upload (HTTP PUT) of exactly this key, type and
   * size, for `expiresInSeconds`. The storage itself refuses anything else.
   * `signedAt` (default: now) lets a test sign a link in the past, so it is
   * already expired, instead of waiting for it (Phase 10, Step 3).
   */
  presignUpload(
    key: string,
    contentType: string,
    size: number,
    expiresInSeconds: number,
    signedAt?: Date,
  ): Promise<string>;
  /** Size and type of a stored file, or null if it doesn't exist. */
  head(key: string): Promise<StoredFileInfo | null>;
  /**
   * The whole file. Throws StoredFileTooLargeError if it is bigger than
   * maxBytes (without downloading more than that), StoredFileNotFoundError
   * if it doesn't exist.
   */
  read(key: string, maxBytes: number): Promise<Buffer>;
  /** Creates the file, or replaces it if the key exists. */
  write(
    key: string,
    body: Buffer,
    contentType: string,
    cacheControl: string,
  ): Promise<void>;
  /** Deletes these files. Keys that don't exist are not an error. */
  delete(keys: string[]): Promise<void>;
}

export class StoredFileNotFoundError extends Error {
  override name = 'StoredFileNotFoundError';
  constructor(key: string) {
    super(`No stored file "${key}"`);
  }
}

export class StoredFileTooLargeError extends Error {
  override name = 'StoredFileTooLargeError';
  constructor(key: string, maxBytes: number) {
    super(`Stored file "${key}" is bigger than ${maxBytes} bytes`);
  }
}
