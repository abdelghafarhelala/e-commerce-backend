import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ApiException } from '../common/errors/api-exception';
import { slugify } from '../common/text/slug';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import {
  ClientSession,
  Connection,
  isValidObjectId,
  Model,
  Types,
} from 'mongoose';
import { CacheService } from '../cache/cache.service';
import { ProductSummaryService } from '../products/product-summary.service';
import {
  CreateAttributeValueDto,
  SizeChartDto,
  UpdateAttributeValueDto,
} from './dto/attribute-value.dto';
import {
  byOrder,
  findByText,
  findTwin,
  ListKind,
  type OptionLists,
  type OptionValue,
} from './option-lists';
import { CreateAttributeDto } from './dto/create-attribute.dto';
import { UpdateAttributeDto } from './dto/update-attribute.dto';
import { Attribute, AttributeDocument } from './schemas/attribute.schema';

const LISTS_CACHE_KEY = 'option-lists';

@Injectable()
export class AttributesService {
  constructor(
    @InjectModel(Attribute.name)
    private readonly attributeModel: Model<AttributeDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly cache: CacheService,
    private readonly summaries: ProductSummaryService,
  ) {}

  async create(dto: CreateAttributeDto): Promise<Attribute> {
    const slug = this.slugFrom(dto.slug ?? dto.name);
    try {
      return await this.attributeModel.create({ name: dto.name, slug });
    } catch (error) {
      this.throwIfDuplicate(error);
      throw error;
    }
  }

  async findAll(
    page = 1,
    limit = 50,
    search?: string,
  ): Promise<{ data: Attribute[]; page: number; totalPages: number }> {
    const filter: Record<string, unknown> = {};
    if (search?.trim()) {
      const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { slug: { $regex: escaped, $options: 'i' } },
      ];
    }

    const skip = (page - 1) * limit;
    const [data, total] = await Promise.all([
      this.attributeModel
        .find(filter)
        .sort({ name: 1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.attributeModel.countDocuments(filter).exec(),
    ]);

    return {
      data,
      page,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /** { slug: how many sizes of products have a value for it }. */
  async usage(): Promise<Record<string, number>> {
    const groups = await this.variants()
      .aggregate<{ _id: string; count: number }>([
        { $project: { option: { $objectToArray: '$options' } } },
        { $unwind: '$option' },
        { $group: { _id: '$option.k', count: { $sum: 1 } } },
      ])
      .toArray();
    return Object.fromEntries(groups.map(({ _id, count }) => [_id, count]));
  }

  async findOne(id: string): Promise<Attribute> {
    if (!isValidObjectId(id)) {
      throw new NotFoundException(`Attribute ${id} not found`);
    }
    const attribute = await this.attributeModel.findById(id).exec();
    if (!attribute) {
      throw new NotFoundException(`Attribute ${id} not found`);
    }
    return attribute;
  }

  async update(id: string, dto: UpdateAttributeDto): Promise<Attribute> {
    if (!isValidObjectId(id)) {
      throw new NotFoundException(`Attribute ${id} not found`);
    }

    // A new name keeps the old slug (links to it stay valid); a new slug
    // is cleaned like on create.
    const payload: UpdateAttributeDto = { ...dto };
    if (dto.slug !== undefined) {
      payload.slug = this.slugFrom(dto.slug);
      const now = await this.findOne(id);
      if (payload.slug !== now.slug) {
        await this.refuseIfUsed(now.slug);
        this.refuseIfList(now);
      }
    }

    try {
      const attribute = await this.attributeModel
        .findByIdAndUpdate(id, payload, {
          returnDocument: 'after',
          runValidators: true,
        })
        .exec();
      if (!attribute) {
        throw new NotFoundException(`Attribute ${id} not found`);
      }
      return attribute;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.throwIfDuplicate(error);
      throw error;
    }
  }

  async remove(id: string): Promise<Attribute> {
    if (!isValidObjectId(id)) {
      throw new NotFoundException(`Attribute ${id} not found`);
    }
    const now = await this.findOne(id);
    await this.refuseIfUsed(now.slug);
    this.refuseIfList(now);
    const attribute = await this.attributeModel.findByIdAndDelete(id).exec();
    if (!attribute) {
      throw new NotFoundException(`Attribute ${id} not found`);
    }
    return attribute;
  }

  // =========================================== the lists of sizes and colors

  /** Straight from the database: for checking what somebody wants to save. */
  async lists(): Promise<OptionLists> {
    const attributes = await this.attributeModel
      .find({ kind: { $in: Object.values(ListKind) } })
      .lean<Attribute[]>()
      .exec();
    const lists: OptionLists = {};
    for (const { kind, slug, values } of attributes) {
      if (kind) lists[kind] = { slug, values };
    }
    return lists;
  }

  /**
   * For showing: the lists rarely change and almost every page needs them, so
   * they are kept in Redis. Nothing to look up (no key at all): no question.
   */
  async listsFor(
    items: { sizeKey?: string | null; colorKey?: string | null }[],
  ): Promise<OptionLists> {
    return items.some(({ sizeKey, colorKey }) => sizeKey || colorKey)
      ? this.shownLists()
      : {};
  }

  /** Both lists as shoppers see them, from the same note in Redis. */
  shownLists(): Promise<OptionLists> {
    return this.cache.getOrBuild(LISTS_CACHE_KEY, 600, () => this.lists());
  }

  addValue(id: string, dto: CreateAttributeValueDto): Promise<Attribute> {
    return this.changeValues(id, (attribute) => {
      const { values } = attribute;
      const { key, ...rest } = dto;
      const value: OptionValue = {
        ...rest,
        key: this.slugFrom(key ?? dto.name),
        order: dto.order ?? Math.max(0, ...values.map((v) => v.order)) + 1,
      };
      const same = values.find((other) => other.key === value.key);
      if (same) throw this.valueExists(same);
      return [...values, value];
    });
  }

  updateValue(
    id: string,
    key: string,
    dto: UpdateAttributeValueDto,
  ): Promise<Attribute> {
    return this.changeValues(id, async (attribute, session) => {
      const value = this.valueOf(attribute, key);
      // null empties a height. Nothing else can be empty: null changes nothing.
      const sent = Object.fromEntries(
        Object.entries(dto).filter(([field, now]) =>
          field.endsWith('HeightCm') ? now !== undefined : now != null,
        ),
      );
      const next: OptionValue = { ...value, ...sent };
      if (next.name !== value.name) {
        // Variants also keep the English name in `options`, which the
        // dashboard, the emails and the SKU maker read.
        await this.variants().updateMany(
          { [`${attribute.kind}Key`]: key },
          { $set: { [`options.${attribute.slug}`]: next.name } },
          { session },
        );
      }
      return attribute.values.map((v) => (v.key === key ? next : v));
    });
  }

  /** The lines it names get their heights. A size it leaves out stays. */
  updateSizeChart(id: string, { sizes }: SizeChartDto): Promise<Attribute> {
    return this.changeValues(id, (attribute) => {
      for (const { key } of sizes) this.valueOf(attribute, key);
      return attribute.values.map((value) => {
        const line = sizes.find(({ key }) => key === value.key);
        return line
          ? {
              ...value,
              minHeightCm: line.minHeightCm,
              maxHeightCm: line.maxHeightCm,
            }
          : value;
      });
    });
  }

  removeValue(id: string, key: string): Promise<Attribute> {
    return this.changeValues(id, async (attribute, session) => {
      this.valueOf(attribute, key);
      const count = (collection: string, field: string) =>
        this.connection
          .db!.collection(collection)
          .countDocuments({ [field]: key }, { session });
      const variants = await count('product_variants', `${attribute.kind}Key`);
      // Photos can belong to a color.
      const products =
        attribute.kind === ListKind.Color
          ? await count('products', 'imageColors.colorKey')
          : 0;
      if (variants + products > 0) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'ATTRIBUTE_VALUE_IN_USE',
          `Products use "${key}"`,
          { variants, products },
        );
      }
      return attribute.values.filter((value) => value.key !== key);
    });
  }

  /**
   * One change of a list. In a transaction: two admins saving at the same
   * moment never lose each other's value (the second one starts again, and
   * sees the first one's).
   */
  private async changeValues(
    id: string,
    change: (
      attribute: Pick<Attribute, 'slug' | 'kind' | 'values'>,
      session: ClientSession,
    ) => OptionValue[] | Promise<OptionValue[]>,
  ): Promise<Attribute> {
    if (!isValidObjectId(id)) {
      throw new NotFoundException(`Attribute ${id} not found`);
    }
    const saved = await this.connection.transaction(async (session) => {
      const attribute = await this.attributeModel
        .findById(id)
        .session(session)
        .exec();
      if (!attribute) {
        throw new NotFoundException(`Attribute ${id} not found`);
      }
      const { kind, slug, values } = attribute.toObject();
      if (!kind) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'ATTRIBUTE_HAS_NO_LIST',
          'Only the size and color attributes have a list of values',
        );
      }
      const next = await change({ kind, slug, values }, session);
      for (const value of next) {
        if (values.includes(value)) continue; // not touched
        value.hex = value.hex?.toUpperCase() ?? null;
        this.checkValue(kind, value);
        const twin = findTwin(next, value);
        if (twin) throw this.valueExists(twin);
        await this.pickForTypedText({ kind, slug }, value, session);
      }
      attribute.values = next.sort(byOrder);
      return attribute.save({ session });
    });
    // Product pages show the names: same rule as after a category change.
    await this.cache.invalidate([LISTS_CACHE_KEY]);
    await this.cache.invalidatePrefix('product:');
    return saved;
  }

  /**
   * Variants with a typed text that was in no list ("XL") have no key. Now the
   * shop says what "XL" is: they get it. Exactly this text only.
   */
  private async pickForTypedText(
    { kind, slug }: { kind: ListKind; slug: string },
    value: OptionValue,
    session: ClientSession,
  ): Promise<void> {
    const field = `${kind}Key`;
    const text = `options.${slug}`;
    const typed: unknown[] = await this.variants().distinct(
      text,
      { [field]: null },
      { session },
    );
    const same = typed.filter(
      (one) => typeof one === 'string' && findByText([value], one),
    );
    if (same.length) {
      const typedIt = { [field]: null, [text]: { $in: same } };
      // Asked before the change: after it, they look like any other variant.
      const products = (await this.variants().distinct('product', typedIt, {
        session,
      })) as Types.ObjectId[];
      await this.variants().updateMany(
        typedIt,
        { $set: { [field]: value.key } },
        { session },
      );
      // The website's filters read a copy of the keys, on the product.
      await this.summaries.refreshMany(products, session);
    }
  }

  /** What a size needs, and what a color needs. */
  private checkValue(kind: ListKind, value: OptionValue): void {
    const { hex, ageGroup } = value;
    const min = value.minHeightCm ?? null;
    const max = value.maxHeightCm ?? null;
    let problem: string | undefined;
    if (kind === ListKind.Color) {
      if (!hex) problem = 'A color needs a hex, like "#BFE3F7"';
      else if (ageGroup || min !== null || max !== null) {
        problem = 'A color has no ageGroup and no height';
      }
    } else if (!ageGroup) problem = 'A size needs an ageGroup';
    else if (hex) problem = 'A size has no hex';
    else if ((min === null) !== (max === null)) {
      problem = 'Send minHeightCm and maxHeightCm together, or none';
    } else if (min !== null && max !== null && min > max) {
      problem = 'minHeightCm can not be more than maxHeightCm';
    }
    if (problem) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'ATTRIBUTE_VALUE_INVALID',
        problem,
      );
    }
  }

  private valueOf({ values }: Pick<Attribute, 'values'>, key: string) {
    const value = values.find((one) => one.key === key);
    if (!value) throw new NotFoundException(`Value ${key} not found`);
    return value;
  }

  private valueExists({ key, name }: OptionValue) {
    return new ApiException(
      HttpStatus.CONFLICT,
      'ATTRIBUTE_VALUE_EXISTS',
      `"${name}" is in the list already`,
      { key },
    );
  }

  /** Products pick from it: without the list, no size could be saved. */
  private refuseIfList({ kind }: Attribute): void {
    if (kind) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'ATTRIBUTE_IS_LIST',
        `This attribute holds the list of ${kind}s: it can be renamed, but not deleted or given another slug`,
      );
    }
  }

  private variants() {
    return this.connection.db!.collection('product_variants');
  }

  /**
   * Sizes keep their values under the slug: { size: "XL" }. Without the
   * attribute, or with another slug, those values would have no name.
   */
  private async refuseIfUsed(slug: string): Promise<void> {
    const sizes = await this.variants().countDocuments({
      [`options.${slug}`]: { $exists: true },
    });
    if (sizes > 0) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'ATTRIBUTE_IN_USE',
        'Sizes of products use this attribute',
        { sizes },
      );
    }
  }

  /** "Big Size!" -> "big-size"; nothing usable left ("!!!") is a 400. */
  private slugFrom(value: string): string {
    const slug = slugify(value);
    if (!slug) {
      throw new BadRequestException(
        'The name or slug needs at least one letter or digit',
      );
    }
    return slug;
  }

  private throwIfDuplicate(error: unknown): void {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code: number }).code === 11000
    ) {
      throw new ConflictException('Attribute name or slug already exists');
    }
  }
}
