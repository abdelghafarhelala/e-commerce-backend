import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CategoriesService } from '../categories/categories.service';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { ProductsService } from '../products/products.service';
import { StoreFiltersService } from '../products/store-filters.service';
import {
  StorefrontFiltersDto,
  StorefrontProductQueryDto,
} from './dto/storefront-product-query.dto';
import { SuggestQueryDto } from './dto/suggest-query.dto';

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
    private readonly storeFilters: StoreFiltersService,
    private readonly categoriesService: CategoriesService,
  ) {}

  @Get('products')
  @ResponseMessage('products retrieved successfully')
  findProducts(@Query() query: StorefrontProductQueryDto) {
    return this.productsService.findPublished(query);
  }

  // Before 'products/:slug', or "suggest" would be read as a slug.
  @Get('products/suggest')
  @ResponseMessage('suggestions retrieved successfully')
  suggest(@Query() query: SuggestQueryDto) {
    return this.productsService.suggest(query.q);
  }

  @Get('products/:slug')
  @ResponseMessage('product retrieved successfully')
  findProduct(@Param('slug') slug: string) {
    return this.productsService.findPublishedBySlug(slug);
  }

  /** "Complete the set": what goes with it, as in the lists. */
  @Get('products/:slug/set')
  @ResponseMessage('set retrieved successfully')
  findSet(@Param('slug') slug: string) {
    return this.productsService.findSet(slug);
  }

  /**
   * The filter panel: every size, color... with its number. Not under
   * "products/", where a product could have the same slug.
   */
  @Get('filters')
  @ResponseMessage('filters retrieved successfully')
  filters(@Query() query: StorefrontFiltersDto) {
    return this.storeFilters.numbers(query);
  }

  @Get('categories/tree')
  @ResponseMessage('categories tree retrieved successfully')
  categoriesTree() {
    return this.categoriesService.findTree();
  }
}
