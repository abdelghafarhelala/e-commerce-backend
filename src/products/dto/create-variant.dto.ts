import { IsTextMap } from '../../common/validators/is-text-map';
import { Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsMongoId,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { DiscountType } from '../enums/discount-type.enum';

export class CreateVariantDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  sku?: string;

  @IsOptional()
  @IsString()
  barcode?: string;

  @IsOptional()
  @IsTextMap()
  options?: Record<string, string>;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  price!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  compareAtPrice?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  stock?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  lowStockThreshold?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** Old way (before Phase 7, Step 8): refused with 400 USE_IMAGE_IDS. */
  @Allow()
  images?: string[];

  /**
   * Upload ids (status "ready"), in order. On update it replaces the whole
   * list; [] removes every image.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsMongoId({ each: true })
  imageIds?: string[];

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsEnum(DiscountType)
  discountType?: DiscountType | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  discountValue?: number | null;
}
