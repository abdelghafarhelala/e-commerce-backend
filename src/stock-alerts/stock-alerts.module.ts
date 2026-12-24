import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AttributesModule } from '../attributes/attributes.module';
import { AuthModule } from '../auth/auth.module';
import { EmailsModule } from '../emails/emails.module';
import {
  ProductVariant,
  ProductVariantSchema,
} from '../products/schemas/product-variant.schema';
import { Product, ProductSchema } from '../products/schemas/product.schema';
import { StockAlert, StockAlertSchema } from './stock-alert.schema';
import {
  AdminStockAlertsController,
  StoreStockAlertsController,
} from './stock-alerts.controller';
import { StockAlertsService } from './stock-alerts.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: StockAlert.name, schema: StockAlertSchema },
      { name: ProductVariant.name, schema: ProductVariantSchema },
      { name: Product.name, schema: ProductSchema },
    ]),
    AuthModule,
    AttributesModule,
    EmailsModule,
  ],
  controllers: [StoreStockAlertsController, AdminStockAlertsController],
  providers: [StockAlertsService],
  exports: [StockAlertsService],
})
export class StockAlertsModule {}
