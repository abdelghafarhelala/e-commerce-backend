import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { NOT_SALES, OrderStatus } from '../orders/order-state';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { LowSize, ProductsService } from '../products/products.service';
import { lastDays, zonedDayRange } from './time-zone';

const DAYS = 7;
const LOW_SIZES = 6;

interface Sales {
  orders: number;
  /** Minor units (piasters). */
  sales: number;
}

export interface Overview {
  today: Sales;
  yesterday: Sales;
  /** The last 7 days, today last. Days without orders too. */
  days: (Sales & { date: string })[];
  /** New orders that somebody has to confirm, however old. */
  toConfirm: number;
  /** Products with a size that is running low. */
  lowStock: number;
  lowSizes: LowSize[];
}

/** The numbers of the dashboard's first screen, in one answer. */
@Injectable()
export class OverviewService {
  private readonly timezone: string;

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly products: ProductsService,
    config: ConfigService,
  ) {
    this.timezone = config.getOrThrow('REPORT_TIMEZONE');
  }

  async get(now = new Date()): Promise<Overview> {
    const [days, toConfirm, { lowStock }, lowSizes] = await Promise.all([
      this.salesByDay(lastDays(now, this.timezone, DAYS)),
      this.orderModel.countDocuments({ status: OrderStatus.Pending }).exec(),
      this.products.totals(),
      this.products.lowSizes(LOW_SIZES),
    ]);
    const salesOf = ({ orders, sales }: Sales): Sales => ({ orders, sales });
    return {
      today: salesOf(days[DAYS - 1]),
      yesterday: salesOf(days[DAYS - 2]),
      days,
      toConfirm,
      lowStock,
      lowSizes,
    };
  }

  /** The same rule as the daily report: when it was PLACED, in shop time. */
  private async salesByDay(dates: string[]): Promise<Overview['days']> {
    const { from } = zonedDayRange(dates[0], this.timezone);
    const found = await this.orderModel
      .aggregate<Sales & { _id: string }>([
        { $match: { createdAt: { $gte: from }, status: { $nin: NOT_SALES } } },
        {
          $group: {
            _id: {
              $dateToString: {
                date: '$createdAt',
                format: '%Y-%m-%d',
                timezone: this.timezone,
              },
            },
            orders: { $sum: 1 },
            sales: { $sum: '$total' },
          },
        },
      ])
      .exec();
    const byDate = new Map(found.map((day) => [day._id, day]));
    return dates.map((date) => ({
      date,
      orders: byDate.get(date)?.orders ?? 0,
      sales: byDate.get(date)?.sales ?? 0,
    }));
  }
}
