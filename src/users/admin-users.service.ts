import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { emailStart, phonePart, wordStart } from '../common/text/search-filter';
import { searchWords } from '../common/text/search-text';
import { NOT_SALES } from '../orders/order-state';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { AdminUserQueryDto, UserSort } from './dto/admin-user-query.dto';
import { Role } from './enums/role.enum';
import { NOT_DELETED, User, UserDocument } from './schemas/user.schema';

const NEW_FOR_DAYS = 30;
const DAY_MS = 86_400_000;

const USER_SORT: Record<UserSort, Record<string, 1 | -1>> = {
  [UserSort.Newest]: { createdAt: -1, _id: -1 },
  [UserSort.Oldest]: { createdAt: 1, _id: 1 },
};

type LeanUser = User & { _id: Types.ObjectId; createdAt: Date };
interface Bought {
  _id: Types.ObjectId;
  orders: number;
  spent: number;
}

/** The dashboard's list of users. Changing them stays in UsersService. */
@Injectable()
export class AdminUsersService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
  ) {}

  async list(query: AdminUserQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const filter = this.filter(query);
    const [users, total] = await Promise.all([
      this.userModel
        .find(filter)
        .sort(USER_SORT[query.sort ?? UserSort.Newest])
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<LeanUser[]>()
        .exec(),
      this.userModel.countDocuments(filter).exec(),
    ]);
    return {
      data: await this.withOrders(users),
      page,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async findOne(id: string) {
    const user = Types.ObjectId.isValid(id)
      ? await this.userModel
          .findOne({ _id: id, ...NOT_DELETED })
          .lean<LeanUser>()
          .exec()
      : null;
    if (!user) throw new NotFoundException(`User ${id} not found`);
    const [view] = await this.withOrders([user]);
    return view;
  }

  /** The numbers on the tabs: they follow every filter except the tabs' own. */
  async roleCounts(query: AdminUserQueryDto) {
    const filter = this.filter({
      ...query,
      role: undefined,
      blocked: undefined,
    });
    const [user, admin, blocked] = await Promise.all(
      [
        { role: Role.User },
        { role: Role.Admin },
        { blockedAt: { $ne: null } },
      ].map((tab) =>
        this.userModel.countDocuments({ ...filter, ...tab }).exec(),
      ),
    );
    return { total: user + admin, user, admin, blocked };
  }

  /** About every user: the list's filters don't change them. */
  async totals(now = new Date()) {
    const since = new Date(now.getTime() - NEW_FOR_DAYS * DAY_MS);
    const [total, newUsers, unverified, buyerIds] = await Promise.all([
      this.userModel.countDocuments(NOT_DELETED).exec(),
      this.userModel
        .countDocuments({ ...NOT_DELETED, createdAt: { $gte: since } })
        .exec(),
      this.userModel
        .countDocuments({ ...NOT_DELETED, emailVerifiedAt: null })
        .exec(),
      this.orderModel
        .aggregate<{ _id: Types.ObjectId }>([
          { $match: { status: { $nin: NOT_SALES } } },
          { $group: { _id: '$user' } },
        ])
        .exec(),
    ]);
    // Orders of deleted accounts stay: don't count those people.
    const buyers = await this.userModel
      .countDocuments({
        ...NOT_DELETED,
        _id: { $in: buyerIds.map(({ _id }) => _id) },
      })
      .exec();
    return { total, newUsers, buyers, unverified };
  }

  private filter({
    search,
    role,
    verified,
    blocked,
  }: AdminUserQueryDto): Record<string, unknown> {
    return {
      ...NOT_DELETED,
      ...(role && { role }),
      ...(verified && {
        emailVerifiedAt: verified === 'true' ? { $ne: null } : null,
      }),
      ...(blocked && {
        blockedAt: blocked === 'true' ? { $ne: null } : null,
      }),
      ...(search && { $or: userSearch(search) }),
    };
  }

  /** One query for the whole page, not one per user. */
  private async withOrders(users: LeanUser[]) {
    const bought = await this.orderModel
      .aggregate<Bought>([
        {
          $match: {
            user: { $in: users.map(({ _id }) => _id) },
            status: { $nin: NOT_SALES },
          },
        },
        {
          $group: {
            _id: '$user',
            orders: { $sum: 1 },
            spent: { $sum: '$total' },
          },
        },
      ])
      .exec();
    const byUser = new Map(bought.map((one) => [String(one._id), one]));
    // Named one by one: a new private field is never shown by accident.
    return users.map((user) => {
      const id = String(user._id);
      return {
        id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        gender: user.gender,
        role: user.role,
        emailVerified: Boolean(user.emailVerifiedAt),
        blocked: Boolean(user.blockedAt),
        createdAt: user.createdAt,
        orders: byUser.get(id)?.orders ?? 0,
        spent: byUser.get(id)?.spent ?? 0,
      };
    });
  }
}

/** The beginning of an email or of the words of a name, or part of a phone. */
function userSearch(text: string): Record<string, unknown>[] {
  const phone = phonePart(text);
  const words = searchWords(text);
  return [
    emailStart(text),
    ...(phone ? [{ phone: { $regex: phone } }] : []),
    ...(words.length > 0
      ? [{ $and: words.map((word) => ({ name: wordStart(word) })) }]
      : []),
  ];
}
