import { OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDefined,
  IsEmail,
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CreateAddressDto } from '../../addresses/dto/address.dto';
import { PaymentMethod } from '../order-state';

export class GiftWrapDto {
  /** The words on the card. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  )
  message?: string | null;
}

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

  /** Wrap it as a gift, at the price of GET /store/settings. */
  @IsOptional()
  @ValidateNested()
  @Type(() => GiftWrapDto)
  giftWrap?: GiftWrapDto;

  /** One coupon per order (Phase 9, decision 2). Check it first with POST /cart/coupon/preview. */
  @IsOptional()
  @IsString()
  @Length(1, 40)
  couponCode?: string;
}

export class GuestAddressDto extends OmitType(CreateAddressDto, [
  'isDefault',
] as const) {}

/** Buying without an account: the address itself instead of its id. */
export class GuestCheckoutDto extends OmitType(CheckoutDto, [
  'addressId',
] as const) {
  @IsDefined()
  @ValidateNested()
  @Type(() => GuestAddressDto)
  address!: GuestAddressDto;

  /** Needed for a card: the payment company sends the receipt there. */
  @ValidateIf(
    (dto: GuestCheckoutDto) =>
      dto.email !== undefined || dto.paymentMethod === PaymentMethod.Card,
  )
  @IsEmail()
  @MaxLength(254)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  email?: string;
}
