import {
  Allow,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Trim } from '../../common/validators/trim';

export class CreateCategoryDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  /** Shown in Arabic. Without it, `name` is shown there too. */
  @IsOptional()
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  nameAr?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  descriptionAr?: string;

  /** Old way (before Phase 7, Step 8): refused with 400 USE_IMAGE_IDS. */
  @Allow()
  image?: string;

  /** A "ready" category-image upload. null removes the image. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsMongoId()
  imageId?: string | null;

  /** Cleaned like a name (slugify): "Running Shoes!" -> "running-shoes". */
  @IsOptional()
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  slug?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsMongoId()
  parent?: string | null;
}
