import { OmitType, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../common/validators/trim';
import { AgeGroup } from '../option-lists';

/** One size or one color of its list. */
export class CreateAttributeValueDto {
  /**
   * The short name products keep and addresses show ("6-9m"), cleaned like a
   * slug. Without it, it is made from `name`. It can never change.
   */
  @IsOptional()
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  key?: string;

  /** English: "6-9 months", "Light Blue". */
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  /** Arabic: "6-9 شهور", "لبني". */
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  nameAr!: string;

  /** Its place in the list, small first. Without it: last. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  order?: number;

  /** Colors only, and needed there: "#BFE3F7". */
  @IsOptional()
  @Matches(/^#[0-9a-f]{6}$/i, { message: 'hex must look like "#BFE3F7"' })
  hex?: string;

  /** Sizes only, and needed there. */
  @IsOptional()
  @IsEnum(AgeGroup)
  ageGroup?: AgeGroup;

  /** Sizes only. The child's height; both ends, or none (null). */
  @IsOptional()
  @IsInt()
  @Min(30)
  @Max(200)
  minHeightCm?: number | null;

  @IsOptional()
  @IsInt()
  @Min(30)
  @Max(200)
  maxHeightCm?: number | null;
}

/** One line of the size chart. Both ends, or none (null). */
export class SizeHeightDto {
  @IsString()
  @MaxLength(60)
  key!: string;

  @ValidateIf((line: SizeHeightDto) => line.minHeightCm !== null)
  @IsInt()
  @Min(30)
  @Max(200)
  minHeightCm!: number | null;

  @ValidateIf((line: SizeHeightDto) => line.maxHeightCm !== null)
  @IsInt()
  @Min(30)
  @Max(200)
  maxHeightCm!: number | null;
}

export class SizeChartDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SizeHeightDto)
  sizes!: SizeHeightDto[];
}

export class UpdateAttributeValueDto extends PartialType(
  OmitType(CreateAttributeValueDto, ['key'] as const),
) {}
