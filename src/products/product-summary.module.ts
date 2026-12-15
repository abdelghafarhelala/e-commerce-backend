import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ProductSummaryService } from './product-summary.service';
import {
  ProductVariant,
  ProductVariantSchema,
} from './schemas/product-variant.schema';
import { Product, ProductSchema } from './schemas/product.schema';

/**
 * Its own small module, so products, orders and jobs can all use the summary
 * without importing each other (no circular imports).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Product.name, schema: ProductSchema },
      { name: ProductVariant.name, schema: ProductVariantSchema },
    ]),
  ],
  providers: [ProductSummaryService],
  exports: [ProductSummaryService],
})
export class ProductSummaryModule {}
