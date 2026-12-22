import { IsEnum, IsOptional } from 'class-validator';
import { ProductSort, StockFilter } from '../admin-product-list';
import { ProductQueryDto } from './product-query.dto';

/**
 * The dashboard's list. These are NOT in ProductQueryDto, because the shop
 * uses that one too: sorting by stock would tell customers how much we have.
 */
export class AdminProductQueryDto extends ProductQueryDto {
  @IsOptional()
  @IsEnum(ProductSort)
  sort?: ProductSort;

  @IsOptional()
  @IsEnum(StockFilter)
  stock?: StockFilter;
}
