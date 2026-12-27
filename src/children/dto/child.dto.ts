import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Trim } from '../../common/validators/trim';

/** As in a review: a child's height. */
const SHORTEST = 40;
const TALLEST = 160;

export class HeightDto {
  @IsInt()
  @Min(SHORTEST)
  @Max(TALLEST)
  cm!: number;
}

class ChildFieldsDto {
  /** The first name is enough. */
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  name!: string;

  /** Whether it is a real day, and not in the future: see the service. */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'birthday must look like "2026-04-20"',
  })
  birthday!: string;
}

export class UpdateChildDto extends PartialType(ChildFieldsDto) {}

export class CreateChildDto extends ChildFieldsDto {
  /** Today's height, if she knows it. */
  @IsOptional()
  @IsInt()
  @Min(SHORTEST)
  @Max(TALLEST)
  heightCm?: number;
}

/** One of them: the height if she sends it, else the age. */
export class FindSizeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(SHORTEST)
  @Max(TALLEST)
  cm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(12 * 12)
  months?: number;
}
