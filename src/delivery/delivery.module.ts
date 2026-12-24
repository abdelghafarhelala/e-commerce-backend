import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import {
  AdminDeliveryController,
  StoreDeliveryController,
} from './delivery.controller';
import { DeliveryService } from './delivery.service';
import {
  DeliverySettings,
  DeliverySettingsSchema,
} from './schemas/delivery-settings.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: DeliverySettings.name, schema: DeliverySettingsSchema },
    ]),
    AuthModule,
  ],
  controllers: [StoreDeliveryController, AdminDeliveryController],
  providers: [DeliveryService],
  exports: [DeliveryService],
})
export class DeliveryModule {}
