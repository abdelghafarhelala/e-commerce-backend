import {
  FileStorage,
  StoredFileInfo,
  StoredFileNotFoundError,
  StoredFileTooLargeError,
} from './file-storage';

interface FakeFile extends StoredFileInfo {
  body: Buffer;
}

/**
 * Keeps files in memory. For unit tests, and for "the storage is down"
 * tests (failNext). Passes the same contract tests as the S3 adapter.
 */
export class FakeFileStorage implements FileStorage {
  files = new Map<string, FakeFile>();
  private failures = 0;

  /** A pretend link: tests can read what it was signed for. */
  presignUpload(
    key: string,
    contentType: string,
    size: number,
    expiresInSeconds: number,
  ): Promise<string> {
    return this.run(() => {
      const query = new URLSearchParams({
        type: contentType,
        size: String(size),
        expires: String(expiresInSeconds),
      });
      return `https://fake-storage.test/${key}?${query}`;
    });
  }

  head(key: string): Promise<StoredFileInfo | null> {
    return this.run(() => {
      const file = this.files.get(key);
      if (!file) {
        return null;
      }
      const { size, contentType, cacheControl } = file;
      return { size, contentType, cacheControl };
    });
  }

  read(key: string, maxBytes: number): Promise<Buffer> {
    return this.run(() => {
      const file = this.files.get(key);
      if (!file) {
        throw new StoredFileNotFoundError(key);
      }
      if (file.size > maxBytes) {
        throw new StoredFileTooLargeError(key, maxBytes);
      }
      return Buffer.from(file.body);
    });
  }

  write(
    key: string,
    body: Buffer,
    contentType: string,
    cacheControl: string,
  ): Promise<void> {
    return this.run(() => {
      this.files.set(key, {
        body: Buffer.from(body),
        size: body.length,
        contentType,
        cacheControl,
      });
    });
  }

  delete(keys: string[]): Promise<void> {
    return this.run(() => {
      keys.forEach((key) => this.files.delete(key));
    });
  }

  /** The next `times` calls throw, like a storage that is down. */
  failNext(times: number) {
    this.failures += times;
  }

  reset() {
    this.files.clear();
    this.failures = 0;
  }

  private run<T>(work: () => T): Promise<T> {
    if (this.failures > 0) {
      this.failures--;
      return Promise.reject(new Error('storage is down'));
    }
    try {
      return Promise.resolve(work());
    } catch (error) {
      return Promise.reject(error as Error);
    }
  }
}
