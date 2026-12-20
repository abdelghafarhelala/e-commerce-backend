import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { DiscountType } from '../enums/discount-type.enum';
import { ProductStatus } from '../enums/product-status.enum';
import { CreateVariantDto } from './create-variant.dto';

export class CreateProductDto {
  @IsString()
  @MinLength(1)
  name!: string;

  @IsOptional()
  @IsString()
  slug?: string;

  @IsOptional()
  @IsString()
  description?: string;

  /** Old way (before Phase 7, Step 8): refused with 400 USE_IMAGE_IDS. */
  @Allow()
  coverImage?: string;

  /** Old way (before Phase 7, Step 8): refused with 400 USE_IMAGE_IDS. */
  @Allow()
  images?: string[];

  /**
   * Upload ids (status "ready"), in order; the first is the cover.
   * On update it replaces the whole list; [] removes every image.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsMongoId({ each: true })
  imageIds?: string[];

  @IsMongoId()
  category!: string;

  @IsOptional()
  @IsString()
  brand?: string;

  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;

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

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateVariantDto)
  variants?: CreateVariantDto[];

  /** Required when `variants` is omitted (default SKU price in cents). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  price?: number;

  /** Optional initial stock for the default SKU. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  stock?: number;
}
