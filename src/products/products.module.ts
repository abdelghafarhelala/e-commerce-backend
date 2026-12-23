import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AttributesModule } from '../attributes/attributes.module';
import { AuthModule } from '../auth/auth.module';
import {
  Category,
  CategorySchema,
} from '../categories/schemas/category.schema';
import { ProductSummaryModule } from './product-summary.module';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import {
  InventoryMovement,
  InventoryMovementSchema,
} from './schemas/inventory-movement.schema';
import {
  ProductVariant,
  ProductVariantSchema,
} from './schemas/product-variant.schema';
import { Product, ProductSchema } from './schemas/product.schema';
import { UploadsModule } from '../uploads/uploads.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Product.name, schema: ProductSchema },
      { name: ProductVariant.name, schema: ProductVariantSchema },
      { name: InventoryMovement.name, schema: InventoryMovementSchema },
      { name: Category.name, schema: CategorySchema },
    ]),
    forwardRef(() => AuthModule),
    AttributesModule,
    ProductSummaryModule,
    UploadsModule,
  ],
  controllers: [ProductsController],
  providers: [ProductsService],
  exports: [ProductsService],
})
export class ProductsModule {}
