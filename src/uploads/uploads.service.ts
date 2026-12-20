import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types, UpdateQuery } from 'mongoose';
import { Upload, UploadDocument } from './schemas/upload.schema';
import { UploadStatus, uploadStatusesBefore } from './upload-state';

@Injectable()
export class UploadsService {
  constructor(
    @InjectModel(Upload.name) private readonly uploads: Model<Upload>,
  ) {}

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
