import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Upload, UploadSchema } from './schemas/upload.schema';
import { UploadsService } from './uploads.service';

/**
 * Uploaded files (Phase 7): the `uploads` collection, its state machine,
 * and (next steps) the admin upload endpoints and the image job.
 */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: Upload.name, schema: UploadSchema }]),
  ],
  providers: [UploadsService],
  exports: [UploadsService],
})
export class UploadsModule {}
