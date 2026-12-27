import { Module } from '@nestjs/common';
import { ReviewsModule } from '../reviews/reviews.module';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { EmailsModule } from '../emails/emails.module';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import {
  ReturnRequest,
  ReturnRequestSchema,
} from '../orders/returns/return.schema';
import { OrdersModule } from '../orders/orders.module';
import { ProductSummaryModule } from '../products/product-summary.module';
import { ReportsModule } from '../reports/reports.module';
import { OutboxModule } from '../outbox/outbox.module';
import { StockAlertsModule } from '../stock-alerts/stock-alerts.module';
import { UploadsModule } from '../uploads/uploads.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import { EmailStaffNotifier } from '../staff-news/email-staff-notifier';
import {
  STAFF_NOTIFIERS,
  type StaffNotifier,
} from '../staff-news/staff-notifier';
import { AdminJobsController } from './admin-jobs.controller';
import { EventsProcessor } from './events.processor';
import { MaintenanceProcessor } from './maintenance.processor';
import { SchedulesService } from './schedules.service';

/** The processors of the events and maintenance queues. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: ReturnRequest.name, schema: ReturnRequestSchema },
      { name: User.name, schema: UserSchema },
    ]),
    AuthModule,
    EmailsModule,
    OutboxModule,
    OrdersModule,
    ReportsModule,
    ProductSummaryModule,
    UploadsModule,
    ReviewsModule,
    StockAlertsModule,
  ],
  controllers: [AdminJobsController],
  providers: [
    EventsProcessor,
    MaintenanceProcessor,
    SchedulesService,
    EmailStaffNotifier,
    {
      // WhatsApp or Telegram later: one more class here.
      provide: STAFF_NOTIFIERS,
      inject: [EmailStaffNotifier],
      useFactory: (email: EmailStaffNotifier): StaffNotifier[] => [email],
    },
  ],
})
export class JobsModule {}
