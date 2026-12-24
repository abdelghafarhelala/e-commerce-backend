import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import {
  Category,
  CategorySchema,
} from '../categories/schemas/category.schema';
import { UploadsModule } from '../uploads/uploads.module';
import {
  AdminBannersController,
  StoreBannersController,
} from './banners.controller';
import { BannersService } from './banners.service';
import { Banner, BannerSchema } from './schemas/banner.schema';

/** The home page's big banner and its occasions, with dates. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Banner.name, schema: BannerSchema },
      { name: Category.name, schema: CategorySchema },
    ]),
    AuthModule,
    UploadsModule,
  ],
  controllers: [StoreBannersController, AdminBannersController],
  providers: [BannersService],
})
export class BannersModule {}
