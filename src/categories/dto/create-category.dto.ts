import {
  Allow,
  IsMongoId,
  IsOptional,
  IsString,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class CreateCategoryDto {
  @IsString()
  @MinLength(1)
  name!: string;

  @IsOptional()
  @IsString()
  description?: string;

  /** Old way (before Phase 7, Step 8): refused with 400 USE_IMAGE_IDS. */
  @Allow()
  image?: string;

  /** A "ready" category-image upload. null removes the image. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsMongoId()
  imageId?: string | null;

  @IsOptional()
  @IsString()
  slug?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsMongoId()
  parent?: string | null;
}
