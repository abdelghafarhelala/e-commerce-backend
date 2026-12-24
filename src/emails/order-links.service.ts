import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Order, OrderDocument } from '../orders/schemas/order.schema';

/** The address of an order on the website, for an email to its customer. */
@Injectable()
export class OrderLinksService {
  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly config: ConfigService,
  ) {}

  /** null: we don't know the website's address, or there is no such order. */
  async of(orderNumber: string): Promise<string | null> {
    const page = this.config.get<string>('PAYMENT_RETURN_URL');
    if (!page) {
      return null;
    }
    const order = await this.orderModel
      .findOne({ orderNumber }, { user: 1, accessToken: 1 })
      .lean()
      .exec();
    // Behind the "#": browsers never send that part, so it's in no log.
    if (order?.accessToken) {
      return `${page}#k=${order.accessToken}`;
    }
    return order?.user
      ? `${page}?order=${encodeURIComponent(orderNumber)}`
      : null;
  }
}
