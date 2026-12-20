import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
} from 'class-validator';

export class AttributeQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  // Phase 8 (OWASP API4): one request never loads more than 100 rows.
  @Max(100)
  limit?: number = 50;

  @IsOptional()
  @IsString()
  @MinLength(1)
  search?: string;
}
