import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Banner, BannerSchema } from '../banners/schemas/banner.schema';
import {
  Category,
  CategorySchema,
} from '../categories/schemas/category.schema';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import {
  ProductVariant,
  ProductVariantSchema,
} from '../products/schemas/product-variant.schema';
import { Product, ProductSchema } from '../products/schemas/product.schema';
import { AdminUploadsController } from './admin-uploads.controller';
import { ImageAttachmentsService } from './image-attachments.service';
import { ImageProcessor } from './image.processor';
import { Upload, UploadSchema } from './schemas/upload.schema';
import { UploadCleanupService } from './upload-cleanup.service';
import { UploadsService } from './uploads.service';

/**
 * Uploaded files (Phase 7): the `uploads` collection, its state machine,
 * and (next steps) the admin upload endpoints and the image job.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Upload.name, schema: UploadSchema },
      // Read by the cleanup: every place that can show an image.
      { name: Product.name, schema: ProductSchema },
      { name: ProductVariant.name, schema: ProductVariantSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Banner.name, schema: BannerSchema },
      { name: Order.name, schema: OrderSchema },
    ]),
  ],
  controllers: [AdminUploadsController],
  providers: [
    UploadsService,
    ImageProcessor,
    ImageAttachmentsService,
    UploadCleanupService,
  ],
  exports: [UploadsService, ImageAttachmentsService, UploadCleanupService],
})
export class UploadsModule {}
