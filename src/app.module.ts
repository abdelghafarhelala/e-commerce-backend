import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { ThrottlerModule } from '@nestjs/throttler';
import { AddressesModule } from './addresses/addresses.module';
import { AttributesModule } from './attributes/attributes.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { CartModule } from './cart/cart.module';
import { ChildrenModule } from './children/children.module';
import { CouponsModule } from './coupons/coupons.module';
import { ReviewsModule } from './reviews/reviews.module';
import { WishlistModule } from './wishlist/wishlist.module';
import { CategoriesModule } from './categories/categories.module';
import { EmailsModule } from './emails/emails.module';
import { FilesModule } from './files/files.module';
import { envValidationSchema } from './config/env.validation';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { AppThrottlerGuard } from './common/rate-limit/app-throttler.guard';
import { RateLimiterService } from './common/rate-limit/rate-limiter.service';
import { RATE_LIMITS, throttle } from './common/rate-limit/rate-limits';
import { RedisThrottlerStorage } from './common/rate-limit/redis-throttler.storage';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { HealthModule } from './health/health.module';
import { JobsModule } from './jobs/jobs.module';
import { LoggingModule } from './common/logging/logging';
import { QueuesModule } from './jobs/queues.module';
import { CacheModule } from './cache/cache.module';
import { OrdersModule } from './orders/orders.module';
import { BannersModule } from './banners/banners.module';
import { ShopSettingsModule } from './shop-settings/shop-settings.module';
import { PaymentsModule } from './payments/payments.module';
import { ProductsModule } from './products/products.module';
import { StockAlertsModule } from './stock-alerts/stock-alerts.module';
import { StorefrontModule } from './storefront/storefront.module';
import { UploadsModule } from './uploads/uploads.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envValidationSchema,
    }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        uri: configService.getOrThrow<string>('MONGO_URI'),
      }),
    }),
    // JSON logs with the request id (Phase 11, Step 0).
    LoggingModule,
    // Redis queues (Phase 5). Every process can add jobs; see JobProcessor.
    QueuesModule,
    // Rate limits (Phase 8): counters in Redis, shared by every API server.
    // One "default" limit for every route; @Throttle() changes it per route.
    ThrottlerModule.forRootAsync({
      inject: [RateLimiterService],
      useFactory: (rateLimiter: RateLimiterService) => ({
        throttlers: [
          { name: 'default', ...throttle(RATE_LIMITS.default).default },
        ],
        storage: new RedisThrottlerStorage(rateLimiter),
      }),
    }),
    CacheModule,
    // /health/live and /health/ready (Phase 11, Step 1).
    HealthModule,
    AuditModule,
    FilesModule,
    EmailsModule,
    JobsModule,
    UsersModule,
    AuthModule,
    CategoriesModule,
    ProductsModule,
    AttributesModule,
    StorefrontModule,
    CartModule,
    CouponsModule,
    ReviewsModule,
    WishlistModule,
    AddressesModule,
    ChildrenModule,
    OrdersModule,
    ShopSettingsModule,
    BannersModule,
    StockAlertsModule,
    PaymentsModule,
    UploadsModule,
  ],
  controllers: [],
  providers: [
    {
      provide: APP_GUARD,
      useClass: AppThrottlerGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
  ],
})
export class AppModule {}
