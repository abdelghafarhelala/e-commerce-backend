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
import { PaymentJobsService } from './payment-jobs.service';
import { PaymentWebhooksController } from './payment-webhooks.controller';
import { Counter, CounterSchema } from './schemas/counter.schema';
import { Order, OrderSchema } from './schemas/order.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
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
  ],
  controllers: [
    CheckoutController,
    GuestCheckoutController,
    GuestOrdersController,
    OrdersController,
    AdminOrdersController,
    PaymentWebhooksController,
  ],
  providers: [
    CheckoutService,
    GuestOrderFinderService,
    OrderNumberService,
    OrdersService,
    PaymentEventsService,
    PaymentJobsService,
    OrderRefundsService,
  ],
  exports: [PaymentJobsService],
})
export class OrdersModule {}
