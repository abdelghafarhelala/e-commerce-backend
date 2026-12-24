import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ApiException } from '../common/errors/api-exception';
import {
  CATEGORY_LINK_FIELDS,
  refuseImageLinks,
  throwIfImageLinks,
} from '../uploads/image-links';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { changesBetween } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';
import {
  ClientSession,
  Connection,
  isValidObjectId,
  Model,
  Types,
} from 'mongoose';
import { BANNERS_CACHE_KEY } from '../banners/banner-rules';
import { CacheService } from '../cache/cache.service';
import { slugify } from '../common/text/slug';
import { ImageAttachmentsService } from '../uploads/image-attachments.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';
import { Category, CategoryDocument } from './schemas/category.schema';

/** Cache keys (Phase 6, Step 8). */
export const TREE_CACHE_KEY = 'categories:tree';
const TREE_TTL_SECONDS = 600;

@Injectable()
export class CategoriesService {
  constructor(
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
    private readonly cache: CacheService,
    @InjectConnection() private readonly connection: Connection,
    private readonly attachments: ImageAttachmentsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Phase 7, Step 5: claims the image (or frees it, with null) and gives the
   * fields to save. `image` keeps its old meaning: one URL (600 px).
   */
  private async categoryImage(
    categoryId: Types.ObjectId,
    imageId: string | null,
    session: ClientSession,
  ) {
    const now = await this.categoryModel
      .findById(categoryId, { imageId: 1 }, { session })
      .lean();
    const [item] = await this.attachments.replace(
      'category',
      categoryId,
      imageId ? [imageId] : [],
      session,
      now?.imageId ? [now.imageId] : [],
    );
    return {
      imageId: imageId ? new Types.ObjectId(imageId) : null,
      imageSet: item ?? null,
      image: item?.medium ?? null,
    };
  }

  /**
   * After any category change: the tree is wrong, and so is every cached
   * product page (it shows its category's name). Category changes are rare
   * admin actions, so deleting all product pages is fine. A banner can lead
   * to a category, so it knows its address.
   */
  private async afterChange(): Promise<void> {
    await this.cache.invalidate([TREE_CACHE_KEY, BANNERS_CACHE_KEY]);
    await this.cache.invalidatePrefix('product:');
  }

  async create(createCategoryDto: CreateCategoryDto): Promise<Category> {
    throwIfImageLinks(
      refuseImageLinks(createCategoryDto, CATEGORY_LINK_FIELDS),
    );
    const parent = createCategoryDto.parent ?? null;
    if (parent) {
      await this.ensureParentExists(parent);
    }

    // A slug the admin typed is used as it is. One made from the name makes
    // room: "Shoes" can be in Girls and in Boys.
    const slug = createCategoryDto.slug
      ? this.slugFrom(createCategoryDto.slug)
      : await this.freeSlug(this.slugFrom(createCategoryDto.name), parent);

    try {
      const saved = await this.connection.transaction(async (session) => {
        const _id = new Types.ObjectId();
        const image =
          createCategoryDto.imageId !== undefined
            ? await this.categoryImage(_id, createCategoryDto.imageId, session)
            : {};
        const category = new this.categoryModel({
          ...createCategoryDto,
          ...image,
          _id,
          slug,
          parent,
        });
        const created = await category.save({ session });
        await this.audit.record(
          {
            action: 'category.create',
            target: { kind: 'category', id: created._id },
            changes: {
              name: created.name,
              slug,
              parent: parent ? String(parent) : null,
            },
          },
          session,
        );
        return created;
      });
      // A new category only changes the tree (no product uses it yet).
      await this.cache.invalidate([TREE_CACHE_KEY]);
      return saved;
    } catch (error) {
      this.throwIfDuplicateSlug(error);
      throw error;
    }
  }

  async findAll(
    page = 1,
    limit = 10,
    parentId?: string,
    all = false,
  ): Promise<{ data: Category[]; page: number; totalPages: number }> {
    const filter: { parent?: string | null } = {};
    if (!all) {
      if (parentId) {
        if (!isValidObjectId(parentId)) {
          throw new BadRequestException('Invalid parentId');
        }
        filter.parent = parentId;
      } else {
        filter.parent = null;
      }
    }

    const skip = (page - 1) * limit;
    const [data, total] = await Promise.all([
      this.categoryModel
        .find(filter)
        .skip(skip)
        .limit(limit)
        .sort({ name: 1 })
        .exec(),
      this.categoryModel.countDocuments(filter).exec(),
    ]);

    return {
      data,
      page,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /** The same for everyone and rarely changed: kept in Redis for 10 min. */
  findTree(): Promise<Record<string, unknown>[]> {
    return this.cache.getOrBuild(TREE_CACHE_KEY, TREE_TTL_SECONDS, () =>
      this.buildTree(),
    );
  }

  /**
   * This category and every one inside it, at any depth. An id that is in no
   * tree comes back alone: no product will match it.
   */
  async withInside(id: string): Promise<string[]> {
    type Node = { id: string; subCategories: Node[] };
    const idsOf = (node: Node): string[] => [
      node.id,
      ...node.subCategories.flatMap(idsOf),
    ];
    const find = (nodes: Node[]): Node | undefined => {
      for (const node of nodes) {
        const found = node.id === id ? node : find(node.subCategories);
        if (found) return found;
      }
    };
    const found = find((await this.findTree()) as unknown as Node[]);
    return found ? idsOf(found) : [id];
  }

  private async buildTree(): Promise<Record<string, unknown>[]> {
    const categories = await this.categoryModel.find().sort({ name: 1 }).exec();
    const childrenByParent = new Map<string, CategoryDocument[]>();
    const roots: CategoryDocument[] = [];

    for (const category of categories) {
      const parentId = category.parent?.toString();
      if (!parentId) {
        roots.push(category);
        continue;
      }
      const siblings = childrenByParent.get(parentId) ?? [];
      siblings.push(category);
      childrenByParent.set(parentId, siblings);
    }

    return roots.map((root) => this.toTreeNode(root, childrenByParent));
  }

  /**
   * { categoryId: how many products point at it }, archived ones too: they
   * also stop it from being deleted. Categories without products are left out.
   */
  async productCounts(): Promise<Record<string, number>> {
    const groups = await this.connection
      .db!.collection('products')
      .aggregate<{ _id: Types.ObjectId; count: number }>([
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ])
      .toArray();
    return Object.fromEntries(
      groups.map(({ _id, count }) => [String(_id), count]),
    );
  }

  async findOne(id: string): Promise<Category> {
    if (!isValidObjectId(id)) {
      throw new NotFoundException(`Category ${id} not found`);
    }
    const category = await this.categoryModel.findById(id).exec();
    if (!category) {
      throw new NotFoundException(`Category ${id} not found`);
    }
    return category;
  }

  async update(
    id: string,
    updateCategoryDto: UpdateCategoryDto,
  ): Promise<Category> {
    throwIfImageLinks(
      refuseImageLinks(updateCategoryDto, CATEGORY_LINK_FIELDS),
    );
    if (!isValidObjectId(id)) {
      throw new NotFoundException(`Category ${id} not found`);
    }

    if (updateCategoryDto.parent !== undefined) {
      if (updateCategoryDto.parent) {
        await this.ensureParentExists(updateCategoryDto.parent);
      }
    }

    const payload: UpdateCategoryDto & { slug?: string } = {
      ...updateCategoryDto,
    };
    if (payload.slug !== undefined) {
      payload.slug = this.slugFrom(payload.slug);
    }

    try {
      const category = await this.connection.transaction(async (session) => {
        const update: Record<string, unknown> = { ...payload };
        if (payload.parent) {
          await this.refuseLoop(id, payload.parent, session);
        }
        if (payload.imageId !== undefined) {
          if (
            !(await this.categoryModel.exists({ _id: id }).session(session))
          ) {
            throw new NotFoundException(`Category ${id} not found`);
          }
          Object.assign(
            update,
            await this.categoryImage(
              new Types.ObjectId(id),
              payload.imageId,
              session,
            ),
          );
        }
        // By default this gives the category BEFORE the change, for the log.
        const before = await this.categoryModel
          .findByIdAndUpdate(id, update, { runValidators: true, session })
          .exec();
        if (!before) {
          throw new NotFoundException(`Category ${id} not found`);
        }
        await this.audit.record(
          {
            action: 'category.update',
            target: { kind: 'category', id: before._id },
            changes: changesBetween(before, update),
          },
          session,
        );
        return this.categoryModel.findById(id).session(session).orFail().exec();
      });
      await this.afterChange(); // saved first, THEN delete the notes
      return category;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.throwIfDuplicateSlug(error);
      throw error;
    }
  }

  async remove(id: string): Promise<Category> {
    if (!isValidObjectId(id)) {
      throw new NotFoundException(`Category ${id} not found`);
    }

    const category = await this.connection.transaction(async (session) => {
      // Phase 9 (decision 6): refused while anything points to it. Before,
      // products were left pointing at a category that no longer existed.
      // Archived products count too: they still point here.
      // One after the other: a transaction runs one operation at a time.
      const subcategories = await this.categoryModel
        .countDocuments({ parent: id })
        .session(session)
        .exec();
      const products = await this.connection
        .db!.collection('products')
        .countDocuments({ category: new Types.ObjectId(id) }, { session });
      if (subcategories > 0 || products > 0) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'CATEGORY_IN_USE',
          'Move its products and subcategories elsewhere first',
          { products, subcategories },
        );
      }
      const deleted = await this.categoryModel
        .findByIdAndDelete(id, { session })
        .exec();
      if (!deleted) {
        throw new NotFoundException(`Category ${id} not found`);
      }
      // Its image is free again: an orphan candidate (Step 7).
      await this.attachments.freeAll('category', [deleted._id], session);
      await this.audit.record(
        {
          action: 'category.delete',
          target: { kind: 'category', id: deleted._id },
          changes: { name: deleted.name, slug: deleted.slug },
        },
        session,
      );
      return deleted;
    });
    await this.afterChange();
    return category;
  }

  /**
   * A category inside its own child is a circle: no root leads to it, so
   * the whole branch disappears from every tree. Walks up from the new
   * parent; meeting the category itself means a circle.
   */
  private async refuseLoop(
    id: string,
    parent: string,
    session: ClientSession,
  ): Promise<void> {
    // Two moves at the same moment ("A into B", "B into A") are each fine
    // alone. Both write this one document, so MongoDB makes the second wait
    // and look again at what the first one saved.
    await this.connection
      .collection<{ _id: string; seq: number }>('counters')
      .updateOne(
        { _id: 'category-moves' },
        { $inc: { seq: 1 } },
        { upsert: true, session },
      );
    let above: string | undefined = parent;
    const seen = new Set<string>(); // an old circle must not run forever
    while (above && !seen.has(above)) {
      if (above === id) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'CATEGORY_LOOP',
          'A category cannot be inside itself or inside its own subcategory',
        );
      }
      seen.add(above);
      const category: { parent?: Types.ObjectId | null } | null =
        await this.categoryModel
          .findById(above, { parent: 1 })
          .session(session)
          .lean()
          .exec();
      above = category?.parent?.toString();
    }
  }

  /** "shoes", or "girls-shoes", or "girls-shoes-2": the first one free. */
  private async freeSlug(slug: string, parent: string | null) {
    const isTaken = (one: string) => this.categoryModel.exists({ slug: one });
    if (!(await isTaken(slug))) {
      return slug;
    }
    const above = parent
      ? await this.categoryModel.findById(parent, { slug: 1 }).lean().exec()
      : null;
    const base = above ? `${above.slug}-${slug}` : slug;
    let free = base;
    for (let number = 2; await isTaken(free); number++) {
      free = `${base}-${number}`;
    }
    return free;
  }

  private async ensureParentExists(parentId: string): Promise<void> {
    if (!isValidObjectId(parentId)) {
      throw new BadRequestException('Invalid parent id');
    }
    const parent = await this.categoryModel.findById(parentId).exec();
    if (!parent) {
      throw new BadRequestException('Parent category not found');
    }
  }

  private toTreeNode(
    category: CategoryDocument,
    childrenByParent: Map<string, CategoryDocument[]>,
  ): Record<string, unknown> {
    const json = category.toJSON() as unknown as Record<string, unknown>;
    const children = childrenByParent.get(category.id) ?? [];
    json.subCategories = children.map((child) =>
      this.toTreeNode(child, childrenByParent),
    );
    return json;
  }

  /**
   * "Running Shoes!" -> "running-shoes"; Arabic letters stay (Phase 10:
   * the old English-only rule turned Arabic names into "" and a 500).
   * Nothing usable left ("!!!") is a 400.
   */
  private slugFrom(value: string): string {
    const slug = slugify(value);
    if (!slug) {
      throw new BadRequestException(
        'The name or slug needs at least one letter or digit',
      );
    }
    return slug;
  }

  private throwIfDuplicateSlug(error: unknown): void {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code: number }).code === 11000
    ) {
      throw new ConflictException('Slug already exists');
    }
  }
}
