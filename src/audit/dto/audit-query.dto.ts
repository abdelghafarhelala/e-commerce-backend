import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../common/validators/trim';
import { type AuditGroup, auditGroups } from '../audit-groups';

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

  @ApiPropertyOptional({
    description: 'Numbered pages instead of a cursor (the dashboard)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ enum: auditGroups })
  @IsOptional()
  @IsIn(auditGroups)
  group?: AuditGroup;

  @ApiPropertyOptional({
    description: 'An order number, a name, a code; or who did it',
  })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ description: 'createdAt >= from (ISO date)' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: 'createdAt < to (ISO date)' })
  @IsOptional()
  @IsISO8601()
  to?: string;
}
