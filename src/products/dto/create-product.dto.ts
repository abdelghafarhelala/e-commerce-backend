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
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { DiscountType } from '../enums/discount-type.enum';
import { ProductGender, Season } from '../enums/audience.enum';
import { ProductStatus } from '../enums/product-status.enum';
import { Trim } from '../../common/validators/trim';
import { ImageColorDto } from './image-color.dto';
import { CreateVariantDto } from './create-variant.dto';

/** More would be a shop, not a set. */
const MAX_IN_SET = 3;

export class CreateProductDto {
  @IsString()
  @MinLength(1)
  name!: string;

  /** Shown in Arabic. Without it (or null), `name` is shown there too. */
  @IsOptional()
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  nameAr?: string | null;

  @IsOptional()
  @IsString()
  slug?: string;

  @IsOptional()
  @IsString()
  description?: string;

  /** Shown in Arabic. */
  @IsOptional()
  @IsString()
  descriptionAr?: string;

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

  /**
   * The photos that belong to a color; the others show every color. On update
   * it replaces the whole list. Not sent: photos that stay keep their color.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique((one?: ImageColorDto) => one?.imageId)
  @ValidateNested({ each: true })
  @Type(() => ImageColorDto)
  imageColors?: ImageColorDto[];

  /** "Complete the set": ids of other products, in order. [] : none. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_IN_SET)
  @ArrayUnique()
  @IsMongoId({ each: true })
  goesWith?: string[];

  @IsMongoId()
  category!: string;

  @IsOptional()
  @IsString()
  brand?: string;

  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;

  /** Who it is for. null: not said. */
  @IsOptional()
  @IsEnum(ProductGender)
  gender?: ProductGender | null;

  /** null: not said. */
  @IsOptional()
  @IsEnum(Season)
  season?: Season | null;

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
