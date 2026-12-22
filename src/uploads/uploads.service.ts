import { InjectQueue } from '@nestjs/bullmq';
import {
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bullmq';
import {
  ClientSession,
  isValidObjectId,
  Model,
  Types,
  UpdateQuery,
} from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import { TooManyRequestsException } from '../common/errors/too-many-requests.exception';
import { RateLimiterService } from '../common/rate-limit/rate-limiter.service';
import { FILE_STORAGE, type FileStorage } from '../files/file-storage';
import { IMAGES_QUEUE } from '../jobs/queues';
import { CreateUploadDto } from './dto/create-upload.dto';
import { Upload, UploadDocument } from './schemas/upload.schema';
import { ImageKeys, incomingKey } from './upload-keys';
import {
  ALLOWED_UPLOAD_TYPES,
  UPLOAD_LINK_SECONDS,
  UPLOAD_LINKS_PER_MINUTE,
} from './upload-rules';
import { UploadStatus, uploadStatusesBefore } from './upload-state';

export interface UploadLink {
  id: string;
  uploadUrl: string;
  method: 'PUT';
  /** The phone must send exactly these, or the storage answers 403. */
  headers: { 'Content-Type': string; 'Content-Length': string };
  expiresAt: Date;
}

/** The answer of `complete`: what happens next, in one word. */
export interface UploadProgress {
  id: string;
  status: UploadStatus;
  rejectedReason?: string | null;
}

/** The job's data: just the id. The job reads the rest from the database. */
export interface ImageJobData {
  uploadId: string;
}

@Injectable()
export class UploadsService {
  private readonly maxBytes: number;
  private readonly publicUrl: string;

  constructor(
    @InjectModel(Upload.name) private readonly uploads: Model<Upload>,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @InjectQueue(IMAGES_QUEUE) private readonly images: Queue<ImageJobData>,
    private readonly rateLimiter: RateLimiterService,
    config: ConfigService,
  ) {
    this.maxBytes = config.getOrThrow<number>('UPLOAD_MAX_BYTES');
    this.publicUrl = config
      .getOrThrow<string>('STORAGE_PUBLIC_URL')
      .replace(/\/+$/, '');
  }

  /**
   * Step 2: permission to upload ONE file, straight to the storage.
   * Our server never touches the file's bytes.
   */
  async createUploadLink(
    dto: CreateUploadDto,
    userId: string,
  ): Promise<UploadLink> {
    if (!ALLOWED_UPLOAD_TYPES.includes(dto.contentType)) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'UPLOAD_TYPE_NOT_ALLOWED',
        `Only ${ALLOWED_UPLOAD_TYPES.join(', ')} can be uploaded`,
        { allowed: ALLOWED_UPLOAD_TYPES },
      );
    }
    if (dto.size > this.maxBytes) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'UPLOAD_TOO_LARGE',
        `The file is bigger than ${this.maxBytes} bytes`,
        { maxBytes: this.maxBytes },
      );
    }
    const links = await this.rateLimiter.consume(
      'upload-link',
      userId,
      UPLOAD_LINKS_PER_MINUTE,
      60,
    );
    if (!links.allowed) {
      throw new TooManyRequestsException(links.retryAfter);
    }

    // The document first: then every file in the bucket is one we know about.
    const upload = await this.uploads.create({
      purpose: dto.purpose,
      uploadedBy: new Types.ObjectId(userId),
      declaredType: dto.contentType,
      declaredSize: dto.size,
    });
    const id = upload._id.toString();
    const uploadUrl = await this.storage.presignUpload(
      incomingKey(id),
      dto.contentType,
      dto.size,
      UPLOAD_LINK_SECONDS,
    );
    return {
      id,
      uploadUrl,
      method: 'PUT',
      headers: {
        'Content-Type': dto.contentType,
        'Content-Length': String(dto.size),
      },
      // Counted from createdAt, a moment BEFORE signing, so it's never
      // later than the link's real expiry.
      expiresAt: new Date(
        upload.createdAt.getTime() + UPLOAD_LINK_SECONDS * 1000,
      ),
    };
  }

  /**
   * Step 3: the app says "the file is uploaded". We don't trust it: we ask
   * the storage. Safe to call twice (or 5 times at once): one job only.
   */
  async complete(id: string, userId: string): Promise<UploadProgress> {
    const upload = await this.findMine(id, userId);
    if (upload.status === UploadStatus.Expired) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'UPLOAD_EXPIRED',
        'This upload expired: ask for a new upload link',
      );
    }
    if (upload.status !== UploadStatus.Pending) {
      return this.progress(upload); // already done: same answer again
    }

    const file = await this.headOrUnavailable(incomingKey(id));
    if (!file || file.size !== upload.declaredSize) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'UPLOAD_NOT_FOUND',
        'The file is not uploaded yet: PUT it to uploadUrl first',
      );
    }

    // The job FIRST, then the status. The job id is fixed per upload, so
    // BullMQ keeps one job even if 5 requests get here at once. If we
    // crashed in between, the upload stays pending and the app's retry
    // works; the job then waits for "processing" (Step 4).
    await this.images.add(
      'process',
      { uploadId: id },
      { jobId: `upload_${id}` },
    );
    const moved = await this.move(id, UploadStatus.Processing);
    // null = another request moved it first: answer what it is now.
    return this.progress(moved ?? (await this.findMine(id, userId)));
  }

  /** GET /admin/uploads/:id: the app polls this until ready or rejected. */
  async view(id: string, userId: string) {
    const upload = await this.findMine(id, userId);
    return {
      id: upload._id.toString(),
      purpose: upload.purpose,
      status: upload.status,
      width: upload.width,
      height: upload.height,
      rejectedReason: upload.rejectedReason,
      images: upload.sizes ? this.urls(upload.sizes) : null,
      createdAt: upload.createdAt,
    };
  }

  /** Public links of the WebP copies (the CDN's address later). */
  urls(keys: ImageKeys): ImageKeys {
    return {
      small: `${this.publicUrl}/${keys.small}`,
      medium: `${this.publicUrl}/${keys.medium}`,
      large: `${this.publicUrl}/${keys.large}`,
    };
  }

  /** Only its uploader sees an upload. Anyone else: "not found" (IDOR). */
  private async findMine(id: string, userId: string): Promise<UploadDocument> {
    const upload = isValidObjectId(id)
      ? await this.uploads.findOne({ _id: id, uploadedBy: userId })
      : null;
    if (!upload) {
      throw new NotFoundException('Upload not found');
    }
    return upload;
  }

  private async headOrUnavailable(key: string) {
    try {
      return await this.storage.head(key);
    } catch {
      throw new ApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'STORAGE_UNAVAILABLE',
        'File storage is not reachable, try again in a moment',
      );
    }
  }

  private progress(upload: UploadDocument): UploadProgress {
    const answer: UploadProgress = {
      id: upload._id.toString(),
      status: upload.status,
    };
    if (upload.status === UploadStatus.Rejected) {
      answer.rejectedReason = upload.rejectedReason;
    }
    return answer;
  }

  /**
   * Moves an upload to `to`, only if its current status allows it.
   * One atomic update: the filter holds the allowed "from" statuses, so if
   * two processes try at once, only one matches. Returns the updated
   * upload, or null if the move wasn't allowed (or the id is unknown).
   */
  move(
    id: Types.ObjectId | string,
    to: UploadStatus,
    set: Omit<UpdateQuery<Upload>, 'status'> = {},
    session?: ClientSession,
  ): Promise<UploadDocument | null> {
    return this.uploads.findOneAndUpdate(
      { _id: id, status: { $in: uploadStatusesBefore(to) } },
      { $set: { ...set, status: to } },
      { returnDocument: 'after', session },
    );
  }
}
