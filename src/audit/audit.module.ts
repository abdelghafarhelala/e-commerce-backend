import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  Category,
  CategorySchema,
} from '../categories/schemas/category.schema';
import { Banner, BannerSchema } from '../banners/schemas/banner.schema';
import { Coupon, CouponSchema } from '../coupons/schemas/coupon.schema';
import {
  ProductVariant,
  ProductVariantSchema,
} from '../products/schemas/product-variant.schema';
import { Product, ProductSchema } from '../products/schemas/product.schema';
import { Review, ReviewSchema } from '../reviews/schemas/review.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { AuditListService } from './audit-list.service';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { AuditLog, AuditLogSchema } from './schemas/audit-log.schema';

/** Global: every module with admin changes records them (Phase 8, Step 7). */
@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AuditLog.name, schema: AuditLogSchema },
      // Only read, for the names of what the lines are about.
      { name: User.name, schema: UserSchema },
      { name: Product.name, schema: ProductSchema },
      { name: ProductVariant.name, schema: ProductVariantSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Coupon.name, schema: CouponSchema },
      { name: Review.name, schema: ReviewSchema },
      { name: Banner.name, schema: BannerSchema },
    ]),
  ],
  controllers: [AuditController],
  providers: [AuditService, AuditListService],
  exports: [AuditService],
})
export class AuditModule {}
