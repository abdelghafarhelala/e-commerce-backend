import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Model } from 'mongoose';
import { localMobile, mobileForms } from '../addresses/governorates';
import { TooManyRequestsException } from '../common/errors/too-many-requests.exception';
import { RateLimiterService } from '../common/rate-limit/rate-limiter.service';
import { RATE_LIMITS } from '../common/rate-limit/rate-limits';
import { customerView } from './customer-view';
import { FindGuestOrderDto } from './dto/order-query.dto';
import { Order, OrderDocument } from './schemas/order.schema';

/**
 * "Where is my order?", for a guest who lost her link: its number and her
 * mobile, together.
 *
 * That is a WEAK proof. Order numbers count up, and many people know her
 * mobile. So it opens less than the link does: where the order is and what is
 * in it, but not her name, street or number, no cancelling, no paying, and
 * never the link's key. And guessing is stopped after some wrong tries.
 */
@Injectable()
export class GuestOrderFinderService {
  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly rateLimiter: RateLimiterService,
  ) {}

  async find({ orderNumber, phone }: FindGuestOrderDto) {
    // Many visitors guessing about one mobile are counted together.
    // (Hashed: no mobile numbers in Redis keys.)
    const id = createHash('sha256').update(localMobile(phone)).digest('hex');
    const { limit, seconds } = RATE_LIMITS.findOrderFailures;
    const wait = await this.rateLimiter.blockedFor('find-order', id, limit);
    if (wait > 0) {
      throw new TooManyRequestsException(wait);
    }
    const order = await this.orderModel
      .findOne({
        orderNumber,
        user: null,
        'shippingAddress.phone': { $in: mobileForms(phone) },
      })
      .exec();
    if (!order) {
      await this.rateLimiter.consume('find-order', id, limit, seconds);
      // The same answer for a wrong number, a wrong mobile, and an order of
      // an account: we don't say which.
      throw new NotFoundException('Order not found');
    }
    const view = customerView(order);
    const { governorate, city } = order.shippingAddress;
    return {
      orderNumber: view.orderNumber,
      status: view.status,
      paymentMethod: view.paymentMethod,
      paymentStatus: view.paymentStatus,
      statusHistory: view.statusHistory,
      items: view.items,
      subtotal: view.subtotal,
      couponDiscount: view.couponDiscount,
      shippingFee: view.shippingFee,
      // Not the words on the card: they are for one person.
      giftWrap: order.giftWrap && { price: order.giftWrap.price },
      total: view.total,
      currency: view.currency,
      deliveryDays: view.deliveryDays,
      returnDays: view.returnDays,
      createdAt: view.createdAt,
      shippingAddress: { governorate, city },
    };
  }
}
