import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Min,
  ValidateIf,
} from 'class-validator';
import { CouponType } from '../schemas/coupon.schema';

export class CreateCouponDto {
  @ApiProperty({
    example: 'RAMADAN25',
    description: 'Letters, digits, - and _; stored in upper case',
  })
  @Matches(/^[A-Za-z0-9_-]{2,30}$/, {
    message: 'code must be 2 to 30 letters, digits, - or _',
  })
  code!: string;

  @ApiProperty({ enum: CouponType })
  @IsEnum(CouponType)
  type!: CouponType;

  @ApiProperty({
    example: 25,
    description: 'percent: 1-100; fixed: minor units (5000 = 50.00 EGP)',
  })
  @IsInt()
  @Min(1)
  value!: number;

  @ApiPropertyOptional({
    example: 20000,
    description: 'Minor units; default 0',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  minSubtotal?: number;

  @ApiPropertyOptional({
    example: 10000,
    nullable: true,
    description: 'Cap for percent coupons, minor units',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  maxDiscount?: number | null;

  @ApiPropertyOptional({
    example: 100,
    nullable: true,
    description: 'Total uses; null = no limit',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  maxUses?: number | null;

  @ApiPropertyOptional({
    enum: [1],
    nullable: true,
    description: '1 = once per customer',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsIn([1])
  perUserLimit?: 1 | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  startsAt?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  endsAt?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
