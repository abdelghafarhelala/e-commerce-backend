import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { type Governorate, localMobile } from '../addresses/governorates';
import { changesBetween } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import {
  cursorFilter,
  decodeCursor,
  NEWEST_FIRST,
  toCursorPage,
  type CursorPage,
} from '../common/pagination/cursor';
import { NOT_SALES } from '../orders/order-state';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { DeliveryService } from '../delivery/delivery.service';
import { computeTotals, type Totals } from '../orders/totals';
import {
  type CouponStateCounts,
  couponsMatching,
  type CouponTotals,
  toStateCounts,
} from './admin-coupon-list';
import {
  couponDiscount,
  couponRefusal,
  type CouponRefusal,
  CouponState,
  couponState,
} from './coupon-rules';
import { CouponQueryDto } from './dto/coupon-query.dto';
import { CreateCouponDto } from './dto/create-coupon.dto';
import { UpdateCouponDto } from './dto/update-coupon.dto';
import {
  CouponRedemption,
  CouponRedemptionDocument,
} from './schemas/coupon-redemption.schema';
import { Coupon, CouponDocument, CouponType } from './schemas/coupon.schema';

export type LeanCoupon = Coupon & { _id: Types.ObjectId };

export type { CouponRefusal };

type CouponView = ReturnType<CouponsService['toView']>;
type Paginated<T> = { data: T[]; page: number; totalPages: number };

/** What an order remembers about its coupon (a snapshot: never updated). */
export interface CouponSnapshot {
  coupon: Types.ObjectId;
  code: string;
  type: CouponType;
  value: number;
  discount: number;
}

const isDuplicateKey = (error: unknown) =>
  (error as { code?: number } | null)?.code === 11000;

/**
 * Who uses a coupon: an account, or a guest, whom we only know by her mobile.
 */
export type CouponUser = { userId: string } | { phone: string };

/** The order fields the coupon release needs. */
interface OrderWithCoupon {
  _id: Types.ObjectId;
  user: Types.ObjectId | null;
  shippingAddress: { phone: string };
  coupon?: CouponSnapshot | null;
}

/** Finds an earlier use of a "once per customer" coupon. */
const onceBy = (who: CouponUser) =>
  'userId' in who
    ? { user: new Types.ObjectId(who.userId), oncePerUser: true }
    : { phone: localMobile(who.phone), oncePerPhone: true };

const redemptionOf = (who: CouponUser, once: boolean) =>
  'userId' in who
    ? { user: new Types.ObjectId(who.userId), oncePerUser: once }
    : { phone: localMobile(who.phone), oncePerPhone: once };

@Injectable()
export class CouponsService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Coupon.name)
    private readonly couponModel: Model<CouponDocument>,
    @InjectModel(CouponRedemption.name)
    private readonly redemptionModel: Model<CouponRedemptionDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly audit: AuditService,
    private readonly delivery: DeliveryService,
  ) {}

  static normalizeCode(raw: string): string {
    return raw.trim().toUpperCase();
  }

  /** How much a coupon takes off this subtotal. Never more than the subtotal. */
  static discountFor(coupon: Coupon, subtotal: number): number {
    return couponDiscount(coupon, subtotal);
  }

  // ===================================================== shopper: check, preview

  /**
   * Can this code be used on this subtotal? Throws 400 COUPON_INVALID with
   * the reason. This is a READ: fine for showing the discount, but NOT the
   * guarantee. Under load, the real check is redeemInTransaction().
   */
  async check(
    rawCode: string,
    subtotal: number,
    /** Nobody: a guest who only looks (we don't know her mobile yet). */
    who?: CouponUser,
    now = new Date(),
  ): Promise<{ coupon: LeanCoupon; discount: number }> {
    const code = CouponsService.normalizeCode(rawCode);
    const coupon = await this.couponModel
      .findOne({ code })
      .lean<LeanCoupon>()
      .exec();
    const refuse = (reason: CouponRefusal, extra: object = {}) =>
      new ApiException(
        HttpStatus.BAD_REQUEST,
        'COUPON_INVALID',
        'This coupon can not be used',
        { reason, code, ...extra },
      );
    if (!coupon) throw refuse('NOT_FOUND');
    const broken = couponRefusal(coupon, subtotal, now);
    if (broken === 'MIN_SUBTOTAL') {
      throw refuse(broken, { minSubtotal: coupon.minSubtotal });
    }
    if (broken) throw refuse(broken);
    if (
      who &&
      coupon.perUserLimit === 1 &&
      (await this.redemptionModel.exists({
        coupon: coupon._id,
        ...onceBy(who),
      }))
    ) {
      throw refuse('ALREADY_USED');
    }
    return { coupon, discount: CouponsService.discountFor(coupon, subtotal) };
  }

  /** POST /cart/coupon/preview: the discount and the total the app should show. */
  async preview(
    rawCode: string,
    subtotal: number,
    userId?: string,
    governorate?: Governorate,
  ): Promise<Totals & { code: string; discount: number; totalAfter: number }> {
    const { coupon, discount } = await this.check(
      rawCode,
      subtotal,
      userId ? { userId } : undefined,
    );
    const rules = await this.delivery.rules(governorate);
    const totals = computeTotals(subtotal, discount, rules);
    return { code: coupon.code, discount, ...totals, totalAfter: totals.total };
  }

  // ========================================== checkout and cancel (in transactions)

  /**
   * Takes one use, inside the checkout transaction. ONE conditional update:
   * "add 1, but only if there is a use left" (and still active, in dates).
   * MongoDB checks and writes in one step, so 500 checkouts racing for the
   * last use can't all pass, as they would with "read, check, write".
   */
  async redeemInTransaction(
    coupon: LeanCoupon,
    who: CouponUser,
    orderId: Types.ObjectId,
    session: ClientSession,
    now = new Date(),
  ): Promise<void> {
    const taken = await this.couponModel
      .findOneAndUpdate(
        {
          _id: coupon._id,
          isActive: true,
          $and: [
            { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
            { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] },
            // usedCount < maxUses, compared with the document's OWN maxUses.
            {
              $or: [
                { maxUses: null },
                { $expr: { $lt: ['$usedCount', '$maxUses'] } },
              ],
            },
          ],
        },
        { $inc: { usedCount: 1 } },
        { returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!taken) {
      // Someone took the last use (or an admin switched it off) since the
      // check. Throwing rolls back the whole order: stock is untouched.
      throw new ApiException(
        HttpStatus.CONFLICT,
        'COUPON_USED_UP',
        'Sorry, this coupon was just used up',
        { code: coupon.code },
      );
    }
    try {
      await this.redemptionModel.create(
        [
          {
            coupon: coupon._id,
            order: orderId,
            ...redemptionOf(who, coupon.perUserLimit === 1),
          },
        ],
        { session },
      );
    } catch (error) {
      // A unique index, by account or by mobile: she already used it.
      if (isDuplicateKey(error)) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'COUPON_ALREADY_USED',
          'You have already used this coupon',
          { code: coupon.code },
        );
      }
      throw error;
    }
  }

  /**
   * A cancelled order gives its use back, in the cancel's transaction.
   * Only if its redemption row was still there: cancelling twice (or a
   * retried transaction) can never give two uses back.
   */
  async releaseInTransaction(
    order: OrderWithCoupon,
    session: ClientSession,
  ): Promise<void> {
    if (!order.coupon) return;
    const removed = await this.redemptionModel
      .deleteOne({ order: order._id }, { session })
      .exec();
    if (removed.deletedCount === 1) {
      await this.couponModel
        .updateOne(
          { _id: order.coupon.coupon, usedCount: { $gt: 0 } },
          { $inc: { usedCount: -1 } },
          { session },
        )
        .exec();
    }
  }

  /**
   * A cancelled card order comes back to life because the money arrived late
   * (Phase 4): it used the coupon after all. Counted again WITHOUT the limit
   * check: the customer already paid the discounted price, so this one use
   * may go one above maxUses. That's the rare, honest exception.
   */
  async reapplyInTransaction(
    order: OrderWithCoupon,
    session: ClientSession,
  ): Promise<void> {
    if (!order.coupon) return;
    const coupon = await this.couponModel
      .findByIdAndUpdate(
        order.coupon.coupon,
        { $inc: { usedCount: 1 } },
        { returnDocument: 'after', session },
      )
      .lean<LeanCoupon>()
      .exec();
    if (!coupon) return;
    // A row only if the unique index allows it (the customer may have used
    // a "once" coupon again meanwhile): checked first, so the transaction
    // never hits a duplicate key error.
    const once = coupon.perUserLimit === 1;
    const who = order.user
      ? { userId: String(order.user) }
      : { phone: order.shippingAddress.phone };
    if (
      once &&
      (await this.redemptionModel
        .exists({ coupon: coupon._id, ...onceBy(who) })
        .session(session))
    ) {
      return;
    }
    await this.redemptionModel.create(
      [
        {
          coupon: coupon._id,
          order: order._id,
          ...redemptionOf(who, once),
        },
      ],
      { session },
    );
  }

  // ================================================================ admin

  async create(dto: CreateCouponDto) {
    const data = { ...dto, code: CouponsService.normalizeCode(dto.code) };
    this.assertRules(data);
    try {
      const coupon = await this.connection.transaction(async (session) => {
        const [created] = await this.couponModel.create([data], { session });
        await this.audit.record(
          {
            action: 'coupon.create',
            target: { kind: 'coupon', id: created._id },
            changes: { ...data },
          },
          session,
        );
        return created;
      });
      return this.toView(coupon.toObject());
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'COUPON_CODE_TAKEN',
          `The code ${data.code} is already used by another coupon`,
        );
      }
      throw error;
    }
  }

  /** Newest first. With `page`: numbered pages. Without: a cursor. */
  async list(
    query: CouponQueryDto,
  ): Promise<CursorPage<CouponView> | Paginated<CouponView>> {
    const limit = query.limit ?? 20;
    const matching = couponsMatching(query);
    if (query.page) {
      const [rows, [counted]] = await Promise.all([
        this.couponModel
          .aggregate<LeanCoupon>([
            ...matching,
            { $sort: NEWEST_FIRST },
            { $skip: (query.page - 1) * limit },
            { $limit: limit },
          ])
          .exec(),
        this.couponModel
          .aggregate<{ total: number }>([...matching, { $count: 'total' }])
          .exec(),
      ]);
      return {
        data: rows.map((c) => this.toView(c)),
        page: query.page,
        totalPages: Math.ceil((counted?.total ?? 0) / limit) || 1,
      };
    }
    const rows = await this.couponModel
      .aggregate<LeanCoupon>([
        ...(query.after
          ? [{ $match: cursorFilter(decodeCursor(query.after)) }]
          : []),
        ...matching,
        { $sort: NEWEST_FIRST },
        { $limit: limit + 1 },
      ])
      .exec();
    const page = toCursorPage(rows, limit);
    return { ...page, data: page.data.map((c) => this.toView(c)) };
  }

  /** The numbers on the tabs: they follow every filter except the state. */
  async stateCounts(query: CouponQueryDto): Promise<CouponStateCounts> {
    return toStateCounts(
      await this.couponModel
        .aggregate<{ _id: CouponState; count: number }>([
          ...couponsMatching({ ...query, state: undefined }),
          { $group: { _id: '$state', count: { $sum: 1 } } },
        ])
        .exec(),
    );
  }

  /** About every coupon: the list's filters don't change them. */
  async totals(): Promise<CouponTotals> {
    const [{ total, byState }, [used], [taken]] = await Promise.all([
      this.stateCounts({}),
      this.couponModel
        .aggregate<{ uses: number }>([
          { $group: { _id: null, uses: { $sum: '$usedCount' } } },
        ])
        .exec(),
      this.orderModel
        .aggregate<{ discounts: number }>([
          {
            $match: { couponDiscount: { $gt: 0 }, status: { $nin: NOT_SALES } },
          },
          { $group: { _id: null, discounts: { $sum: '$couponDiscount' } } },
        ])
        .exec(),
    ]);
    return {
      total,
      active: byState[CouponState.Active],
      uses: used?.uses ?? 0,
      discounts: taken?.discounts ?? 0,
    };
  }

  async findOne(id: string) {
    return this.toView(await this.findOrThrow(id));
  }

  async update(id: string, dto: UpdateCouponDto) {
    const before = await this.findOrThrow(id);
    this.assertRules({ ...before, ...dto });
    const updated = await this.connection.transaction(async (session) => {
      const doc = await this.couponModel
        .findByIdAndUpdate(
          before._id,
          { $set: dto },
          { returnDocument: 'after', session },
        )
        .lean<LeanCoupon>()
        .exec();
      await this.audit.record(
        {
          action: 'coupon.update',
          target: { kind: 'coupon', id: before._id },
          changes: changesBetween(before, dto),
        },
        session,
      );
      return doc!;
    });
    return this.toView(updated);
  }

  /** "Delete" for a coupon: it stops working at once, history stays. */
  async deactivate(id: string) {
    const before = await this.findOrThrow(id);
    const updated = await this.connection.transaction(async (session) => {
      const doc = await this.couponModel
        .findByIdAndUpdate(
          before._id,
          { $set: { isActive: false } },
          { returnDocument: 'after', session },
        )
        .lean<LeanCoupon>()
        .exec();
      await this.audit.record(
        {
          action: 'coupon.deactivate',
          target: { kind: 'coupon', id: before._id },
          changes: { isActive: { from: before.isActive, to: false } },
        },
        session,
      );
      return doc!;
    });
    return this.toView(updated);
  }

  private async findOrThrow(id: string): Promise<LeanCoupon> {
    const coupon = Types.ObjectId.isValid(id)
      ? await this.couponModel.findById(id).lean<LeanCoupon>().exec()
      : null;
    if (!coupon) {
      throw new NotFoundException('Coupon not found');
    }
    return coupon;
  }

  /** Rules that depend on more than one field. */
  private assertRules(c: {
    type?: CouponType;
    value?: number;
    startsAt?: string | Date | null;
    endsAt?: string | Date | null;
  }) {
    if (c.type === CouponType.Percent && (c.value ?? 0) > 100) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'COUPON_RULES',
        'A percent coupon can take off at most 100',
      );
    }
    if (c.startsAt && c.endsAt && new Date(c.endsAt) <= new Date(c.startsAt)) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'COUPON_RULES',
        'endsAt must be after startsAt',
      );
    }
  }

  toView(c: LeanCoupon) {
    return {
      id: String(c._id),
      code: c.code,
      type: c.type,
      value: c.value,
      minSubtotal: c.minSubtotal,
      maxDiscount: c.maxDiscount,
      maxUses: c.maxUses,
      usedCount: c.usedCount,
      perUserLimit: c.perUserLimit,
      startsAt: c.startsAt,
      endsAt: c.endsAt,
      isActive: c.isActive,
      state: couponState(c, new Date()),
      createdAt: c.createdAt,
    };
  }
}
