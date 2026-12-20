import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types, UpdateQuery } from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import { RateLimiterService } from '../common/rate-limiter.service';
import { FILE_STORAGE, type FileStorage } from '../files/file-storage';
import { CreateUploadDto } from './dto/create-upload.dto';
import { Upload, UploadDocument } from './schemas/upload.schema';
import { incomingKey } from './upload-keys';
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

@Injectable()
export class UploadsService {
  private readonly maxBytes: number;

  constructor(
    @InjectModel(Upload.name) private readonly uploads: Model<Upload>,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly rateLimiter: RateLimiterService,
    config: ConfigService,
  ) {
    this.maxBytes = config.getOrThrow<number>('UPLOAD_MAX_BYTES');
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
    if (
      !(await this.rateLimiter.hit(
        'upload-link',
        userId,
        UPLOAD_LINKS_PER_MINUTE,
        60,
      ))
    ) {
      throw new ApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'TOO_MANY_REQUESTS',
        'Too many upload links, try again in a minute',
      );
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
      { new: true, session },
    );
  }
}
