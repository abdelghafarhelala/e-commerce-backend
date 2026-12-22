import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { NOT_SALES, OrderStatus } from '../orders/order-state';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { LowSize, ProductsService } from '../products/products.service';
import { lastDays, zonedDayRange } from './time-zone';

/** How far back the charts can look. */
export const CHART_DAYS = [7, 30, 90];
const BEST_SELLERS = 5;
const PLACES = 5;
const LOW_SIZES = 6;

interface Sales {
  orders: number;
  /** Minor units (piasters). */
  sales: number;
}

export interface Overview {
  today: Sales;
  yesterday: Sales;
  /** New orders that somebody has to confirm, however old. */
  toConfirm: number;
  /** Products with a size that is running low. */
  lowStock: number;
  lowSizes: LowSize[];
}

export interface Charts {
  /** Today last. Days without orders too. */
  days: (Sales & { date: string })[];
  /** Every order of these days, sold or not. Only statuses that have some. */
  statuses: { status: OrderStatus; orders: number }[];
  /** By how many pieces were sold. */
  topProducts: { id: string; name: string; quantity: number; sales: number }[];
  /** Where the money comes from, the most first. */
  governorates: (Sales & { governorate: string })[];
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
    const [[yesterday, today], toConfirm, { lowStock }, lowSizes] =
      await Promise.all([
        this.salesByDay(lastDays(now, this.timezone, 2)),
        this.orderModel.countDocuments({ status: OrderStatus.Pending }).exec(),
        this.products.totals(),
        this.products.lowSizes(LOW_SIZES),
      ]);
    const salesOf = ({ orders, sales }: Sales): Sales => ({ orders, sales });
    return {
      today: salesOf(today),
      yesterday: salesOf(yesterday),
      toConfirm,
      lowStock,
      lowSizes,
    };
  }

  /** The charts, over the last `count` days in the shop's time. */
  async charts(count: number, now = new Date()): Promise<Charts> {
    const dates = lastDays(now, this.timezone, count);
    const { from } = zonedDayRange(dates[0], this.timezone);
    const sold = { createdAt: { $gte: from }, status: { $nin: NOT_SALES } };
    const [days, statuses, topProducts, governorates] = await Promise.all([
      this.salesByDay(dates),
      this.orderModel
        .aggregate<Charts['statuses'][number]>([
          { $match: { createdAt: { $gte: from } } },
          { $group: { _id: '$status', orders: { $sum: 1 } } },
          { $sort: { orders: -1, _id: 1 } },
          { $project: { _id: 0, status: '$_id', orders: 1 } },
        ])
        .exec(),
      this.orderModel
        .aggregate<Charts['topProducts'][number]>([
          { $match: sold },
          { $sort: { createdAt: -1 } }, // $first: the name it has now
          { $unwind: '$items' },
          {
            $group: {
              _id: '$items.product',
              name: { $first: '$items.name' },
              quantity: { $sum: '$items.quantity' },
              sales: { $sum: '$items.lineTotal' },
            },
          },
          { $sort: { quantity: -1, sales: -1, _id: 1 } },
          { $limit: BEST_SELLERS },
          {
            $project: {
              _id: 0,
              id: { $toString: '$_id' },
              name: 1,
              quantity: 1,
              sales: 1,
            },
          },
        ])
        .exec(),
      this.orderModel
        .aggregate<Charts['governorates'][number]>([
          { $match: sold },
          {
            $group: {
              _id: '$shippingAddress.governorate',
              orders: { $sum: 1 },
              sales: { $sum: '$total' },
            },
          },
          { $sort: { sales: -1, _id: 1 } },
          { $limit: PLACES },
          { $project: { _id: 0, governorate: '$_id', orders: 1, sales: 1 } },
        ])
        .exec(),
    ]);
    return { days, statuses, topProducts, governorates };
  }

  /** The same rule as the daily report: when it was PLACED, in shop time. */
  private async salesByDay(dates: string[]): Promise<Charts['days']> {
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
