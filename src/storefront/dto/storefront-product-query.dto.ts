import { OmitType } from '@nestjs/swagger';
import { ProductQueryDto } from '../../products/dto/product-query.dto';

/**
 * Same filters as the admin list, minus `status`: shoppers can't ask for
 * drafts. With `whitelist: true`, a `?status=` query is stripped.
 */
export class StorefrontProductQueryDto extends OmitType(ProductQueryDto, [
  'status',
] as const) {}
