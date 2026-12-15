import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ProductQueryDto } from '../../products/dto/product-query.dto';

/**
 * Same filters as the admin list, minus `status`: shoppers can't ask for
 * drafts. With `whitelist: true`, a `?status=` query is stripped.
 *
 * Paging (Phase 6, Step 4): `after` (a cursor from the previous answer's
 * `nextCursor`) for endless scrolling; `page` only for old app versions.
 * `page` has NO default here, so we can tell "not sent" from "page 1".
 */
export class StorefrontProductQueryDto extends OmitType(ProductQueryDto, [
  'status',
  'page',
] as const) {
  @ApiPropertyOptional({
    description:
      'Old app versions only: page number. Answers { data, page, totalPages }.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    description:
      "The previous answer's nextCursor. Treat it as a black box: never build or change it.",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  after?: string;
}
