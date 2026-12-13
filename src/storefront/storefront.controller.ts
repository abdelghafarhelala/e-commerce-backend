import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CategoriesService } from '../categories/categories.service';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { ProductsService } from '../products/products.service';
import { StorefrontProductQueryDto } from './dto/storefront-product-query.dto';

/**
 * Public, read-only catalog for shoppers (guests included).
 * Separate from the admin routes on purpose: different audience, different
 * data (no drafts, no inactive variants, no stock counts).
 */
@ApiTags('storefront')
@Controller('store')
export class StorefrontController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly categoriesService: CategoriesService,
  ) {}

  @Get('products')
  @ResponseMessage('products retrieved successfully')
  findProducts(@Query() query: StorefrontProductQueryDto) {
    return this.productsService.findPublished(query);
  }

  @Get('products/:slug')
  @ResponseMessage('product retrieved successfully')
  findProduct(@Param('slug') slug: string) {
    return this.productsService.findPublishedBySlug(slug);
  }

  @Get('categories/tree')
  @ResponseMessage('categories tree retrieved successfully')
  categoriesTree() {
    return this.categoriesService.findTree();
  }
}
