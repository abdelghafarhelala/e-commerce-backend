import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import {
  ShopSettings,
  ShopSettingsSchema,
} from './schemas/shop-settings.schema';
import {
  AdminSettingsController,
  StoreSettingsController,
} from './shop-settings.controller';
import { ShopSettingsService } from './shop-settings.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ShopSettings.name, schema: ShopSettingsSchema },
    ]),
    AuthModule,
  ],
  controllers: [StoreSettingsController, AdminSettingsController],
  providers: [ShopSettingsService],
  exports: [ShopSettingsService],
})
export class ShopSettingsModule {}
