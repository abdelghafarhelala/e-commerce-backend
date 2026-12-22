import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { EmailsModule } from '../emails/emails.module';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { ProductsModule } from '../products/products.module';
import { DailyReport, DailyReportSchema } from './daily-report.schema';
import { OverviewController } from './overview.controller';
import { OverviewService } from './overview.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: DailyReport.name, schema: DailyReportSchema },
    ]),
    AuthModule,
    EmailsModule,
    ProductsModule,
  ],
  controllers: [ReportsController, OverviewController],
  providers: [ReportsService, OverviewService],
  exports: [ReportsService],
})
export class ReportsModule {}
