import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateCouponDto } from './create-coupon.dto';

/** The code can't change: it's what shoppers were told, and on old orders. */
export class UpdateCouponDto extends PartialType(
  OmitType(CreateCouponDto, ['code'] as const),
) {}
