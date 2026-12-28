import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AddressesModule } from '../addresses/addresses.module';
import { AttributesModule } from '../attributes/attributes.module';
import { AuthModule } from '../auth/auth.module';
import { CartModule } from '../cart/cart.module';
import { CouponsModule } from '../coupons/coupons.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { OutboxModule } from '../outbox/outbox.module';
import { PaymentsModule } from '../payments/payments.module';
import { ProductSummaryModule } from '../products/product-summary.module';
import {
  InventoryMovement,
  InventoryMovementSchema,
} from '../products/schemas/inventory-movement.schema';
import {
  ProductVariant,
  ProductVariantSchema,
} from '../products/schemas/product-variant.schema';
import { Product, ProductSchema } from '../products/schemas/product.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  CheckoutController,
  GuestCheckoutController,
} from './checkout.controller';
import { CheckoutService } from './checkout.service';
import { GuestOrderFinderService } from './guest-order-finder.service';
import { OrderNumberService } from './order-number.service';
import {
  AdminOrdersController,
  GuestOrdersController,
  OrdersController,
} from './orders.controller';
import { OrdersService } from './orders.service';
import { OrderRefundsService } from './order-refunds.service';
import { PaymentEventsService } from './payment-events.service';
import { REFUND_NEWS } from './refund-news';
import { PaymentJobsService } from './payment-jobs.service';
import { PaymentWebhooksController } from './payment-webhooks.controller';
import { Counter, CounterSchema } from './schemas/counter.schema';
import { Order, OrderSchema } from './schemas/order.schema';
import { ShopSettingsModule } from '../shop-settings/shop-settings.module';
import { PieceStockService } from './returns/piece-stock.service';
import { ReturnOptionsService } from './returns/return-options.service';
import { ReturnRefundsService } from './returns/return-refunds.service';
import { ReturnRequest, ReturnRequestSchema } from './returns/return.schema';
import { ReturnsDeskService } from './returns/returns-desk.service';
import {
  AdminReturnsController,
  GuestReturnsController,
  OrderReturnsController,
} from './returns/returns.controller';
import { ReturnsService } from './returns/returns.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: ReturnRequest.name, schema: ReturnRequestSchema },
      { name: Counter.name, schema: CounterSchema },
      { name: ProductVariant.name, schema: ProductVariantSchema },
      { name: Product.name, schema: ProductSchema },
      { name: InventoryMovement.name, schema: InventoryMovementSchema },
      { name: User.name, schema: UserSchema },
    ]),
    AuthModule,
    AttributesModule,
    CartModule,
    CouponsModule,
    DeliveryModule,
    AddressesModule,
    PaymentsModule,
    OutboxModule,
    ProductSummaryModule,
    ShopSettingsModule,
  ],
  controllers: [
    CheckoutController,
    GuestCheckoutController,
    GuestOrdersController,
    OrdersController,
    AdminOrdersController,
    OrderReturnsController,
    GuestReturnsController,
    AdminReturnsController,
    PaymentWebhooksController,
  ],
  providers: [
    CheckoutService,
    GuestOrderFinderService,
    OrderNumberService,
    OrdersService,
    PaymentEventsService,
    { provide: REFUND_NEWS, useExisting: PaymentEventsService },
    PaymentJobsService,
    OrderRefundsService,
    PieceStockService,
    ReturnOptionsService,
    ReturnRefundsService,
    ReturnsDeskService,
    ReturnsService,
  ],
  exports: [PaymentJobsService],
})
export class OrdersModule {}
