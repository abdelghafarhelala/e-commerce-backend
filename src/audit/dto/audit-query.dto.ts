import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class AuditQueryDto {
  @ApiPropertyOptional({ example: 'product' })
  @IsOptional()
  @Matches(/^[a-z]{1,30}$/, {
    message: 'targetKind must be a word like product',
  })
  targetKind?: string;

  @ApiPropertyOptional({ description: 'An id, or an order number' })
  @IsOptional()
  @Matches(/^[A-Za-z0-9-]{1,40}$/, {
    message: 'targetId must be an id or an order number',
  })
  targetId?: string;

  @ApiPropertyOptional({ description: 'The admin user id' })
  @IsOptional()
  @IsMongoId()
  actor?: string;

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
