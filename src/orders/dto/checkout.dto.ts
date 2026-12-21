import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
} from 'class-validator';
import { PaymentMethod } from '../order-state';

export class CheckoutDto {
  @IsMongoId()
  addressId!: string;

  @IsEnum(PaymentMethod)
  paymentMethod!: PaymentMethod;

  /**
   * The total (minor units) the app SHOWED the customer. If the server's
   * total differs, checkout refuses with 409 TOTAL_CHANGED: we never charge
   * an amount the customer didn't see.
   */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedTotal!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  /** One coupon per order (Phase 9, decision 2). Check it first with POST /cart/coupon/preview. */
  @IsOptional()
  @IsString()
  @Length(1, 40)
  couponCode?: string;
}
