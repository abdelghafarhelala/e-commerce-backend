import { Processor } from '@nestjs/bullmq';
import { Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Job } from 'bullmq';
import { isValidObjectId, Model } from 'mongoose';
import {
  FILE_STORAGE,
  StoredFileNotFoundError,
  StoredFileTooLargeError,
  type FileStorage,
} from '../files/file-storage';
import { JobProcessor } from '../jobs/job-processor';
import { IMAGES_QUEUE } from '../jobs/queues';
import { ImageRejectedError, processImage } from './image-processing';
import { Upload } from './schemas/upload.schema';
import {
  imageKeys,
  incomingKey,
  type ImageSizeName,
  widthsFor,
} from './upload-keys';
import { UploadStatus } from './upload-state';
import { UploadsService, type ImageJobData } from './uploads.service';

/** Each key is used once and never changes: keep it a year (Step 6). */
export const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/**
 * Step 4: checks an uploaded file and makes its WebP sizes, in the worker
 * (100-500 ms of CPU per photo would slow the API for everyone).
 * Concurrency 2: resizing is CPU work, more at once doesn't go faster.
 *
 * Safe to run twice. The order is chosen for that:
 *   write the sizes → mark ready → delete the original.
 * A crash before "ready": the retry writes the same keys again (same
 * content) and marks ready. A crash after "ready": the retry sees ready and
 * stops; the forgotten original is deleted by the bucket's lifecycle rule
 * on incoming/ (Step 7).
 */
@Processor(IMAGES_QUEUE, { autorun: false, concurrency: 2 })
export class ImageProcessor extends JobProcessor {
  private readonly maxBytes: number;

  constructor(
    @InjectModel(Upload.name) private readonly uploadModel: Model<Upload>,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly uploads: UploadsService,
    config: ConfigService,
  ) {
    super();
    this.maxBytes = config.getOrThrow<number>('UPLOAD_MAX_BYTES');
  }

  async handle(job: Job<ImageJobData>): Promise<void> {
    const id = job.data.uploadId;
    const upload = isValidObjectId(id)
      ? await this.uploadModel.findById(id).lean()
      : null;
    if (!upload || upload.status !== UploadStatus.Processing) {
      if (upload?.status === UploadStatus.Pending) {
        // `complete` adds the job BEFORE it moves the status. Either it is
        // about to, or it crashed in between: retry later (backoff).
        throw new Error(`upload ${id} is not processing yet`);
      }
      return; // deleted, or already ready / rejected / expired: done
    }

    let original: Buffer;
    try {
      original = await this.storage.read(incomingKey(id), this.maxBytes);
    } catch (error) {
      if (error instanceof StoredFileTooLargeError) {
        return this.reject(id, 'file too large');
      }
      if (error instanceof StoredFileNotFoundError) {
        // `complete` saw it, so it was removed since (e.g. more than a day
        // in processing, and the lifecycle rule deleted it).
        return this.reject(id, 'file missing');
      }
      throw error; // storage down: retry
    }

    let image: Awaited<ReturnType<typeof processImage>>;
    try {
      image = await processImage(original, widthsFor(upload.purpose));
    } catch (error) {
      if (error instanceof ImageRejectedError) {
        return this.reject(id, error.message);
      }
      throw error;
    }

    const keys = imageKeys(id, upload.purpose);
    await Promise.all(
      (Object.keys(keys) as ImageSizeName[]).map((size) =>
        this.storage.write(
          keys[size],
          image.files[size],
          'image/webp',
          IMAGE_CACHE_CONTROL,
        ),
      ),
    );
    await this.uploads.move(id, UploadStatus.Ready, {
      sizes: keys,
      width: image.width,
      height: image.height,
    });
    // Not needed any more, and it may contain EXIF (GPS...).
    await this.storage.delete([incomingKey(id)]);
    this.logger.log(
      `upload ${id} ready (${image.width}×${image.height}, ${original.length} bytes)`,
    );
  }

  /** Nothing public was written. The original goes: we never serve it. */
  private async reject(id: string, reason: string): Promise<void> {
    await this.uploads.move(id, UploadStatus.Rejected, {
      rejectedReason: reason,
    });
    await this.storage.delete([incomingKey(id)]);
    this.logger.warn(`upload ${id} rejected: ${reason}`);
  }
}
