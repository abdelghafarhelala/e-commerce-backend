import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { CartModule } from '../cart/cart.module';
import {
  AdminCouponsController,
  CouponPreviewController,
} from './coupons.controller';
import { CouponsService } from './coupons.service';
import {
  CouponRedemption,
  CouponRedemptionSchema,
} from './schemas/coupon-redemption.schema';
import { Coupon, CouponSchema } from './schemas/coupon.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Coupon.name, schema: CouponSchema },
      { name: CouponRedemption.name, schema: CouponRedemptionSchema },
    ]),
    AuthModule,
    CartModule,
  ],
  controllers: [AdminCouponsController, CouponPreviewController],
  providers: [CouponsService],
  exports: [CouponsService],
})
export class CouponsModule {}
