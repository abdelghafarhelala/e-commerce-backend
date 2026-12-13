import { Type } from 'class-transformer';
import { IsInt, IsMongoId, Max, Min } from 'class-validator';
import { CART_MAX_QUANTITY_PER_LINE } from '../cart.constants';

/**
 * Only an id and a quantity. NO price, name or anything else: with
 * `whitelist: true`, extra fields sent by the client are dropped.
 */
export class AddCartItemDto {
  @IsMongoId()
  variantId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CART_MAX_QUANTITY_PER_LINE)
  quantity!: number;
}

/** Set a line's quantity. 0 removes the line. */
export class UpdateCartItemDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(CART_MAX_QUANTITY_PER_LINE)
  quantity!: number;
}
