import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AdminAlertsService } from '../emails/admin-alerts.service';
import { EmailsService } from '../emails/emails.service';
import { OrderStatus } from '../orders/order-state';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { DailyReport, DailyReportDocument } from './daily-report.schema';
import { previousDay, zonedDayRange } from './time-zone';

/** Not sales: cancelled orders, and card orders still waiting to be paid. */
const NOT_SALES = [OrderStatus.Cancelled, OrderStatus.AwaitingPayment];

interface Totals {
  orders: number;
  revenue: number;
}

@Injectable()
export class ReportsService {
  private readonly timezone: string;

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(DailyReport.name)
    private readonly reportModel: Model<DailyReportDocument>,
    private readonly emails: EmailsService,
    private readonly adminAlerts: AdminAlertsService,
    config: ConfigService,
  ) {
    this.timezone = config.getOrThrow('REPORT_TIMEZONE');
  }

  /** The nightly job: yesterday (business time) -> report -> admins. */
  async runNightly(now = new Date(), date = previousDay(now, this.timezone)) {
    const report = await this.buildDaily(date);
    for (const to of await this.adminAlerts.recipients()) {
      await this.emails.enqueue({
        key: `daily-report:${date}:${to}`,
        to,
        template: 'daily-report',
        params: {
          date,
          orders: report.orders,
          revenue: report.revenue,
          averageOrderValue: report.averageOrderValue,
          topProducts: report.topProducts.slice(0, 5),
        },
      });
    }
    return report;
  }

  /**
   * Builds (or rebuilds) one day. Upsert on the unique date: a retried or
   * re-run job overwrites the day instead of adding a second one.
   * Sales = orders PLACED that day that aren't cancelled or unpaid.
   */
  async buildDaily(date: string): Promise<DailyReport> {
    const { from, to } = zonedDayRange(date, this.timezone);
    const [result] = await this.orderModel.aggregate<{
      totals: Totals[];
      topProducts: DailyReport['topProducts'];
      byGovernorate: DailyReport['byGovernorate'];
    }>([
      {
        $match: {
          createdAt: { $gte: from, $lt: to },
          status: { $nin: NOT_SALES },
        },
      },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                orders: { $sum: 1 },
                revenue: { $sum: '$total' },
              },
            },
          ],
          topProducts: [
            { $unwind: '$items' },
            {
              $group: {
                _id: '$items.product',
                name: { $first: '$items.name' },
                quantity: { $sum: '$items.quantity' },
                revenue: { $sum: '$items.lineTotal' },
              },
            },
            { $sort: { revenue: -1, _id: 1 } },
            { $limit: 10 },
            {
              $project: {
                _id: 0,
                product: '$_id',
                name: 1,
                quantity: 1,
                revenue: 1,
              },
            },
          ],
          byGovernorate: [
            {
              $group: {
                _id: '$shippingAddress.governorate',
                orders: { $sum: 1 },
                revenue: { $sum: '$total' },
              },
            },
            { $sort: { revenue: -1, _id: 1 } },
            {
              $project: { _id: 0, governorate: '$_id', orders: 1, revenue: 1 },
            },
          ],
        },
      },
    ]);
    const { orders, revenue } = result.totals[0] ?? { orders: 0, revenue: 0 };
    const report: DailyReport = {
      date,
      timezone: this.timezone,
      from,
      to,
      orders,
      revenue,
      averageOrderValue: orders ? Math.round(revenue / orders) : 0,
      topProducts: result.topProducts.map((p) => ({
        ...p,
        product: new Types.ObjectId(p.product),
      })),
      byGovernorate: result.byGovernorate,
    };
    await this.reportModel.updateOne({ date }, report, { upsert: true });
    return report;
  }

  async find(date: string) {
    const report = await this.reportModel.findOne({ date }).lean().exec();
    if (!report) {
      throw new NotFoundException(`No report for ${date}`);
    }
    return report;
  }
}
