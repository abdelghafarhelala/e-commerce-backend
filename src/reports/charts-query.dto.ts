import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsOptional } from 'class-validator';
import { CHART_DAYS } from './overview.service';

export class ChartsQueryDto {
  @ApiPropertyOptional({ enum: CHART_DAYS, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsIn(CHART_DAYS)
  days?: number;
}
