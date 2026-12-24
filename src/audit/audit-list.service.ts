import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Category } from '../categories/schemas/category.schema';
import {
  cursorFilter,
  decodeCursor,
  NEWEST_FIRST,
  toCursorPage,
} from '../common/pagination/cursor';
import {
  escapeRegex,
  nameOrEmail,
  wordStart,
} from '../common/text/search-filter';
import { searchWords } from '../common/text/search-text';
import { Banner } from '../banners/schemas/banner.schema';
import { Coupon } from '../coupons/schemas/coupon.schema';
import { ProductVariant } from '../products/schemas/product-variant.schema';
import { Product } from '../products/schemas/product.schema';
import { dayIn, zonedDayRange } from '../reports/time-zone';
import { Review } from '../reviews/schemas/review.schema';
import { NOT_DELETED, User } from '../users/schemas/user.schema';
import {
  AUDIT_GROUPS,
  type AuditGroup,
  auditGroups,
  groupOf,
} from './audit-groups';
import type { AuditQueryDto } from './dto/audit-query.dto';
import { AuditLog, type AuditLogDocument } from './schemas/audit-log.schema';

const DAY_MS = 86_400_000;
const REFUNDS = ['order.refund', 'return.refund'];
/** A product that was sold is archived instead: for an admin, the same. */
const DELETIONS = [
  'product.delete',
  'product.archive',
  'variant.delete',
  'category.delete',
  'banner.delete',
  'user.delete',
];

type Filter = Record<string, unknown>;
type Line = AuditLog & { _id: Types.ObjectId };

interface Named {
  name: string;
  nameAr?: string | null;
}
interface Known extends Named {
  /** Of a size: the product it belongs to. */
  productId?: string;
  /** Of a coupon: is its value a percentage, or money? */
  couponType?: string;
}

/**
 * Reading the audit log. The lines have only ids, so the names are looked up
 * here: what the thing is called NOW, or, once it is gone, the name in the
 * line itself. Writing stays in AuditService.
 */
@Injectable()
export class AuditListService {
  private readonly timezone: string;

  constructor(
    @InjectModel(AuditLog.name)
    private readonly auditModel: Model<AuditLogDocument>,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Product.name) private readonly products: Model<Product>,
    @InjectModel(ProductVariant.name)
    private readonly variants: Model<ProductVariant>,
    @InjectModel(Category.name) private readonly categories: Model<Category>,
    @InjectModel(Coupon.name) private readonly coupons: Model<Coupon>,
    @InjectModel(Review.name) private readonly reviews: Model<Review>,
    @InjectModel(Banner.name) private readonly banners: Model<Banner>,
    config: ConfigService,
  ) {
    this.timezone = config.getOrThrow('REPORT_TIMEZONE');
  }

  /** Newest first. With `page`: numbered pages. Without: a cursor. */
  async list(query: AuditQueryDto) {
    const limit = query.limit ?? 20;
    const filter = await this.filter(query);
    const { page } = query;
    if (page) {
      const [lines, total] = await Promise.all([
        this.auditModel
          .find(filter)
          .sort(NEWEST_FIRST)
          .skip((page - 1) * limit)
          .limit(limit)
          .lean<Line[]>()
          .exec(),
        this.auditModel.countDocuments(filter).exec(),
      ]);
      return {
        data: await this.withNames(lines),
        page,
        totalPages: Math.ceil(total / limit) || 1,
      };
    }
    const lines = await this.auditModel
      .find(filter)
      .sort(NEWEST_FIRST)
      .limit(limit + 1)
      .lean<Line[]>()
      .exec();
    const found = toCursorPage(lines, limit);
    return { ...found, data: await this.withNames(found.data) };
  }

  async findOne(id: string) {
    const line = Types.ObjectId.isValid(id)
      ? await this.auditModel.findById(id).lean<Line>().exec()
      : null;
    if (!line) throw new NotFoundException(`Audit line ${id} not found`);
    const [view] = await this.withNames([line]);
    return view;
  }

  /** The numbers on the tabs: they follow every filter except the group. */
  async groupCounts(query: AuditQueryDto) {
    const kinds = await this.auditModel
      .aggregate<{ _id: string; count: number }>([
        { $match: await this.filter({ ...query, group: undefined }) },
        { $group: { _id: '$target.kind', count: { $sum: 1 } } },
      ])
      .exec();
    const byGroup = Object.fromEntries(
      auditGroups.map((group) => [group, 0]),
    ) as Record<AuditGroup, number>;
    let total = 0;
    for (const { _id, count } of kinds) {
      const group = groupOf(_id);
      if (group) byGroup[group] += count;
      total += count;
    }
    return { total, byGroup };
  }

  /** What admins did, without what the server does by itself. */
  async totals(now = new Date()) {
    const { from } = zonedDayRange(dayIn(now, this.timezone), this.timezone);
    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
    const count = (since: Date, actions?: string[]) =>
      this.auditModel
        .countDocuments({
          'actor.role': 'admin',
          createdAt: { $gte: since },
          ...(actions && { action: { $in: actions } }),
        })
        .exec();
    const [today, week, refunds, deleted] = await Promise.all([
      count(from),
      count(ago(7)),
      count(ago(30), REFUNDS),
      count(ago(30), DELETIONS),
    ]);
    return { today, week, refunds, deleted };
  }

  private async filter(query: AuditQueryDto): Promise<Filter> {
    const { targetKind, targetId, actor, group, search, from, to } = query;
    const { page, after } = query;
    const all: Filter[] = [];
    if (targetKind) all.push({ 'target.kind': targetKind });
    if (targetId) all.push({ 'target.id': targetId });
    if (actor) all.push({ 'actor.userId': actor });
    if (group) all.push({ 'target.kind': { $in: AUDIT_GROUPS[group] } });
    if (from) all.push({ createdAt: { $gte: new Date(from) } });
    if (to) all.push({ createdAt: { $lt: new Date(to) } });
    if (after && !page) all.push(cursorFilter(decodeCursor(after)));
    if (search) all.push({ $or: await this.search(search) });
    return all.length > 0 ? { $and: all } : {};
  }

  /**
   * The lines have no names, so: which of the things (and people) in the log
   * match? Only those in the log are looked at, not the whole catalog.
   */
  private async search(text: string): Promise<Filter[]> {
    const [targets, actors] = await Promise.all([
      this.auditModel
        .aggregate<{ _id: string; ids: string[] }>([
          { $group: { _id: { kind: '$target.kind', id: '$target.id' } } },
          { $group: { _id: '$_id.kind', ids: { $push: '$_id.id' } } },
        ])
        .exec(),
      this.auditModel.distinct('actor.userId').exec(),
    ]);
    const idsOf = (kind: string) =>
      objectIds(targets.find(({ _id }) => _id === kind)?.ids ?? []);
    const words = searchWords(text);
    /** All the words in this field. No words ("?!"): nothing. */
    const named = (field: string): Filter =>
      words.length > 0
        ? { $and: words.map((word) => ({ [field]: wordStart(word) })) }
        : { _id: null };
    const start = { $regex: `^${escapeRegex(text)}`, $options: 'i' };

    const variants = await this.variants
      .find({ _id: { $in: idsOf('variant') } }, { product: 1, sku: 1 })
      .lean()
      .exec();
    // Without phones: 000001 of an order is in many of them.
    const [people, users, products, categories, coupons, reviews, banners] =
      await Promise.all([
        this.ids(this.users, objectIds(actors), { $or: nameOrEmail(text) }),
        this.ids(this.users, idsOf('user'), {
          ...NOT_DELETED,
          $or: nameOrEmail(text),
        }),
        this.ids(
          this.products,
          [...idsOf('product'), ...variants.map(({ product }) => product)],
          words.length > 0
            ? {
                $and: words.map((word) => ({
                  searchText: { $regex: `(^| )${word}` },
                })),
              }
            : { _id: null },
        ),
        this.ids(this.categories, idsOf('category'), {
          $or: [named('name'), named('nameAr')],
        }),
        this.ids(this.coupons, idsOf('coupon'), { code: start }),
        this.ids(this.reviews, idsOf('review'), named('authorName')),
        this.ids(this.banners, idsOf('banner'), {
          $or: [named('titleAr'), named('titleEn')],
        }),
      ]);
    const sizes = variants
      .filter(
        ({ product, sku }) =>
          products.includes(String(product)) ||
          sku?.toLowerCase().startsWith(text.toLowerCase()),
      )
      .map(({ _id }) => String(_id));
    const about = (kind: string, ids: string[]): Filter => ({
      'target.kind': kind,
      'target.id': { $in: ids },
    });
    return [
      { 'actor.userId': { $in: people } },
      about('user', users),
      about('product', products),
      about('variant', sizes),
      about('category', categories),
      about('coupon', coupons),
      about('review', reviews),
      about('banner', banners),
      {
        'target.kind': { $in: AUDIT_GROUPS.orders },
        'target.id': { $regex: escapeRegex(text), $options: 'i' },
      },
      // Gone by now: only the line still knows the name.
      ...(words.length > 0
        ? ['name', 'titleAr', 'titleEn'].map((field) =>
            named(`changes.${field}`),
          )
        : []),
      { 'changes.email': start },
      { 'changes.sku': start },
    ];
  }

  private async ids<T>(
    model: Model<T>,
    among: Types.ObjectId[],
    filter: Filter,
  ): Promise<string[]> {
    const found = await model
      .find({ $and: [{ _id: { $in: among } }, filter] }, { _id: 1 })
      .lean<{ _id: Types.ObjectId }[]>()
      .exec();
    return found.map(({ _id }) => String(_id));
  }

  /** A few queries for the whole page, not a few per line. */
  private async withNames(lines: Line[]) {
    const idsOf = (kind: string) =>
      objectIds(
        lines
          .filter(({ target }) => target.kind === kind)
          .map(({ target }) => target.id),
      );
    const inChanges = lines.map(categoriesIn);
    const actorIds = objectIds(lines.map(({ actor }) => actor.userId));

    const [people, variants, categories, coupons, reviews, banners] =
      await Promise.all([
        this.users
          .find(
            { _id: { $in: [...actorIds, ...idsOf('user')] }, ...NOT_DELETED },
            { name: 1, email: 1 },
          )
          .lean()
          .exec(),
        this.variants
          .find({ _id: { $in: idsOf('variant') } }, { product: 1 })
          .lean()
          .exec(),
        this.categories
          .find(
            { _id: { $in: [...idsOf('category'), ...inChanges.flat()] } },
            { name: 1, nameAr: 1 },
          )
          .lean()
          .exec(),
        this.coupons
          .find({ _id: { $in: idsOf('coupon') } }, { code: 1, type: 1 })
          .lean()
          .exec(),
        this.reviews
          .find({ _id: { $in: idsOf('review') } }, { authorName: 1 })
          .lean()
          .exec(),
        this.banners
          .find({ _id: { $in: idsOf('banner') } }, { titleAr: 1, titleEn: 1 })
          .lean()
          .exec(),
      ]);
    // A deleted size: the line itself says of which product it was.
    const productOf = new Map([
      ...lines.flatMap(({ target, changes }): [string, string][] =>
        typeof changes?.product === 'string'
          ? [[target.id, changes.product]]
          : [],
      ),
      ...variants.map((v): [string, string] => [
        String(v._id),
        String(v.product),
      ]),
    ]);
    const products = await this.products
      .find(
        {
          _id: { $in: [...idsOf('product'), ...objectIds(productOf.values())] },
        },
        { name: 1 },
      )
      .lean()
      .exec();

    const person = byId(people, ({ name, email }) => ({ name, email }));
    const category = byId(categories, ({ name, nameAr }) => ({
      name,
      nameAr: nameAr ?? null,
    }));
    const product = byId(products, ({ name }) => ({ name }));
    const coupon = byId(coupons, ({ code, type }) => ({
      name: code,
      couponType: type,
    }));
    const review = byId(reviews, ({ authorName }) => ({ name: authorName }));

    const banner = byId(banners, ({ titleAr, titleEn }) => ({
      name: titleEn,
      nameAr: titleAr,
    }));

    const known = ({ kind, id }: Line['target']): Known | undefined => {
      switch (kind) {
        case 'order':
        case 'return':
          return { name: id }; // these are never deleted
        case 'user':
          return person.get(id);
        case 'product':
          return product.get(id);
        case 'variant': {
          const productId = productOf.get(id);
          const its = productId && product.get(productId);
          return its ? { ...its, productId } : undefined;
        }
        case 'category':
          return category.get(id);
        case 'coupon':
          return coupon.get(id);
        case 'review':
          return review.get(id);
        case 'banner':
          return banner.get(id);
        default:
          return undefined;
      }
    };

    return lines.map((line, index) => {
      const { _id, action, actor, target, changes, requestId, createdAt } =
        line;
      const now = known(target);
      const who = actor.userId ? person.get(actor.userId) : undefined;
      return {
        id: String(_id),
        action,
        actor: {
          ...actor,
          name: who?.name ?? null,
          email: who?.email ?? null,
        },
        target: {
          ...target,
          name: now?.name ?? nameIn(changes),
          nameAr: now ? (now.nameAr ?? null) : textIn(changes, 'titleAr'),
          productId: now?.productId ?? null,
          couponType: now?.couponType ?? null,
          exists: now !== undefined,
        },
        changes: changes ?? {},
        /** Of the categories in `changes`, which has only their ids. */
        names: Object.fromEntries(
          inChanges[index].flatMap((id) => {
            const one = category.get(String(id));
            return one ? [[String(id), one]] : [];
          }),
        ),
        requestId,
        createdAt,
      };
    });
  }
}

/** Only real ones: a line's target can also be "cleanup". */
const objectIds = (ids: Iterable<unknown>): Types.ObjectId[] =>
  [...ids]
    .filter((id): id is string => typeof id === 'string' && isId(id))
    .map((id) => new Types.ObjectId(id));

const isId = (text: string) => /^[0-9a-f]{24}$/.test(text);

const byId = <T extends { _id: unknown }, View>(
  documents: T[],
  view: (document: T) => View,
) => new Map(documents.map((one) => [String(one._id), view(one)]));

/** `category` of a product and `parent` of a category, before and after. */
function categoriesIn({ changes = {} }: Line): Types.ObjectId[] {
  const values = [
    changes.category,
    changes.parent,
    changes.linkCategoryId,
  ].flatMap((value) =>
    value && typeof value === 'object'
      ? [(value as { from?: unknown }).from, (value as { to?: unknown }).to]
      : [value],
  );
  return objectIds(values);
}

/** A line about a new or a deleted thing says what it was called. */
function nameIn(changes: Line['changes']): string | null {
  for (const field of ['name', 'code', 'email', 'sku', 'titleEn']) {
    const text = textIn(changes, field);
    if (text !== null) return text;
  }
  return null;
}

function textIn(changes: Line['changes'], field: string): string | null {
  const value = changes?.[field];
  return typeof value === 'string' ? value : null;
}
