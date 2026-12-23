import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AgeGroup } from '../../attributes/option-lists';
import { ProductQueryDto } from '../../products/dto/product-query.dto';
import { ProductGender, Season } from '../../products/enums/audience.enum';
import { StoreSort } from '../../products/store-sort';

/**
 * "6-9m,9-12m", or size=6-9m&size=9-12m: a list, each value once, in order
 * (the same choice is then always the same note in the cache). Nothing in it
 * ("size="): not sent. An object stays one, for the type check to refuse.
 */
const toList = ({ value }: { value: unknown }): unknown => {
  const all = Array.isArray(value) ? value : [value];
  if (!all.every((one) => typeof one === 'string')) return value;
  const list = all.flatMap((one) => one.split(',')).map((one) => one.trim());
  const found = [...new Set(list.filter(Boolean))].sort();
  return found.length ? found : undefined;
};
const MANY = 50;

/**
 * What a shopper can filter by. The same for the list and for the numbers
 * beside the filters, so both always mean the same products.
 *
 * The admin list's filters, minus `status`: shoppers can't ask for drafts.
 * With `whitelist: true`, a `?status=` query is stripped.
 */
export class StorefrontFiltersDto extends OmitType(ProductQueryDto, [
  'status',
  'page',
  'limit',
] as const) {
  @ApiPropertyOptional({
    type: String,
    description: 'Keys of the size list, with commas: 6-9m,9-12m',
  })
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(MANY)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  size?: string[];

  @ApiPropertyOptional({
    type: String,
    description: 'Keys of the color list, with commas: blue,light-blue',
  })
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(MANY)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  color?: string[];

  @ApiPropertyOptional({
    type: String,
    description: 'Age groups, with commas: 0-3m, 3-6m, 6-12m, 1-3y, 3-7y',
  })
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @IsEnum(AgeGroup, { each: true })
  age?: AgeGroup[];

  @ApiPropertyOptional({
    type: String,
    description: 'girl, boy (each also finds "both"), or both',
  })
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @IsEnum(ProductGender, { each: true })
  gender?: ProductGender[];

  @ApiPropertyOptional({
    type: String,
    description: 'summer, winter (each also finds "all_year"), or all_year',
  })
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @IsEnum(Season, { each: true })
  season?: Season[];
}

/**
 * Paging (Phase 6, Step 4): `after` (a cursor from the previous answer's
 * `nextCursor`) for endless scrolling; `page` only for old app versions.
 * `page` has NO default here, so we can tell "not sent" from "page 1".
 */
export class StorefrontProductQueryDto extends StorefrontFiltersDto {
  @ApiPropertyOptional({
    description:
      'Old app versions only: page number. Answers { data, page, totalPages }.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100) // Phase 8 (OWASP API4), as in the admin list.
  limit?: number = 10;

  @ApiPropertyOptional({
    description:
      "The previous answer's nextCursor. Treat it as a black box: never build or change it.",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  after?: string;

  @ApiPropertyOptional({
    enum: StoreSort,
    description:
      'newest (default), price_asc, price_desc: by the "from" price. A cursor only continues the order it came from.',
  })
  @IsOptional()
  @IsEnum(StoreSort)
  sort?: StoreSort;
}
