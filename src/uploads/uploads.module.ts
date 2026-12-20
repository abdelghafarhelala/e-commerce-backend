import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminUploadsController } from './admin-uploads.controller';
import { ImageAttachmentsService } from './image-attachments.service';
import { ImageProcessor } from './image.processor';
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
  controllers: [AdminUploadsController],
  providers: [UploadsService, ImageProcessor, ImageAttachmentsService],
  exports: [UploadsService, ImageAttachmentsService],
})
export class UploadsModule {}
