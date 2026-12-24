import { OmitType, PartialType } from '@nestjs/mapped-types';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ReviewFit } from '../review-fit';
import { Trim } from '../../common/validators/trim';

export class CreateReviewDto {
  @ApiProperty({ minimum: 1, maximum: 5, example: 4 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  body?: string;

  @ApiPropertyOptional({ enum: ReviewFit, description: 'null: not said' })
  @IsOptional()
  @IsEnum(ReviewFit)
  fit?: ReviewFit | null;

  @ApiPropertyOptional({
    minimum: 40,
    maximum: 160,
    example: 71,
    description: 'How tall the child is. null: not said, or taken back',
  })
  @IsOptional()
  @IsInt()
  @Min(40)
  @Max(160)
  heightCm?: number | null;

  @ApiPropertyOptional({
    description: 'Which one of the product she bought, for the size',
  })
  @IsOptional()
  @IsMongoId()
  variantId?: string;
}

/** The size stays the one she bought. */
export class UpdateReviewDto extends PartialType(
  OmitType(CreateReviewDto, ['rating', 'variantId'] as const),
) {
  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  // Not @IsOptional(): that lets null in, and null has no average.
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;
}

export class ReviewListQueryDto {
  @ApiPropertyOptional({ description: 'nextCursor from the previous page' })
  @IsOptional()
  @IsString()
  after?: string;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

const MANY = 50;

export class MyReviewsQueryDto extends ReviewListQueryDto {
  @ApiPropertyOptional({
    type: String,
    description: 'Only of these products: ids, with commas',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter(Boolean) : value,
  )
  @IsArray()
  @ArrayMaxSize(MANY)
  @IsMongoId({ each: true })
  products?: string[];
}

export class ProductReviewQueryDto extends ReviewListQueryDto {
  @ApiPropertyOptional({ enum: [1, 2, 3, 4, 5] })
  @IsOptional()
  @Type(() => Number)
  @IsIn([1, 2, 3, 4, 5])
  rating?: number;
}

/** What the tabs of the dashboard's list show. */
export enum ReviewStatus {
  Shown = 'shown',
  Hidden = 'hidden',
}

export enum ReviewSort {
  Newest = 'newest',
  Oldest = 'oldest',
}

export class AdminReviewQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ enum: ReviewStatus })
  @IsOptional()
  @IsEnum(ReviewStatus)
  status?: ReviewStatus;

  @ApiPropertyOptional({ enum: [1, 2, 3, 4, 5] })
  @IsOptional()
  @Type(() => Number)
  @IsIn([1, 2, 3, 4, 5])
  rating?: number;

  @ApiPropertyOptional({
    description: "Words of the customer's name, the title or the text",
  })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: ReviewSort })
  @IsOptional()
  @IsEnum(ReviewSort)
  sort?: ReviewSort;
}
