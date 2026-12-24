import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { EGYPT_MOBILE, Governorate } from '../../addresses/governorates';
import { OrderSort } from '../admin-order-list';
import { OrderPaymentStatus, OrderStatus, PaymentMethod } from '../order-state';

export class OrderListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;
}

/** The two tabs of "my orders". */
export enum OrderGroup {
  /** Still on its way to her. */
  Current = 'current',
  /** Delivered, returned or cancelled. */
  Past = 'past',
}

export class MyOrdersQueryDto extends OrderListQueryDto {
  @IsOptional()
  @IsEnum(OrderGroup)
  group?: OrderGroup;
}

/** A guest without her link: both together, see GuestOrderFinderService. */
export class FindGuestOrderDto {
  @IsString()
  @MaxLength(32)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  orderNumber!: string;

  @Matches(EGYPT_MOBILE, {
    message: 'phone must be an Egyptian mobile number (01xxxxxxxxx)',
  })
  phone!: string;
}

export enum CustomerKind {
  Account = 'account',
  Guest = 'guest',
}

export class AdminOrderQueryDto extends OrderListQueryDto {
  /** Bought with an account, or without. */
  @IsOptional()
  @IsEnum(CustomerKind)
  customer?: CustomerKind;

  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @IsOptional()
  @IsEnum(OrderPaymentStatus)
  paymentStatus?: OrderPaymentStatus;

  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  /** Where it is delivered. */
  @IsOptional()
  @IsEnum(Governorate)
  governorate?: Governorate;

  /** Piasters, included. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minTotal?: number;

  /** Piasters, included. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxTotal?: number;

  @IsOptional()
  @IsEnum(OrderSort)
  sort?: OrderSort;

  /** Part of an order number, a name, a phone or an email. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  search?: string;

  /** createdAt >= from (ISO date) */
  @IsOptional()
  @IsISO8601()
  from?: string;

  /** createdAt < to (ISO date) */
  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  orderNumber?: string;

  /** Customer email (exact match). */
  @IsOptional()
  @IsEmail()
  email?: string;
}

export class UpdateOrderStatusDto {
  @IsEnum(OrderStatus)
  status!: OrderStatus;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class CancelOrderDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
