import {
  IsMongoId,
  IsOptional,
  IsString,
  IsUrl,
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

  @IsOptional()
  @IsUrl({ require_tld: false })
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
