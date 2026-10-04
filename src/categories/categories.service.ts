import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';
import { Category, CategoryDocument } from './schemas/category.schema';

@Injectable()
export class CategoriesService {
  constructor(
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
  ) {}

  async create(createCategoryDto: CreateCategoryDto): Promise<Category> {
    const parent = createCategoryDto.parent ?? null;
    if (parent) {
      await this.ensureParentExists(parent);
    }

    const slug =
      createCategoryDto.slug?.trim().toLowerCase() ||
      this.slugify(createCategoryDto.name);

    try {
      const category = new this.categoryModel({
        ...createCategoryDto,
        slug,
        parent,
      });
      return await category.save();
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

  async findTree(): Promise<Record<string, unknown>[]> {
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
    if (!isValidObjectId(id)) {
      throw new NotFoundException(`Category ${id} not found`);
    }

    if (updateCategoryDto.parent !== undefined) {
      if (updateCategoryDto.parent === id) {
        throw new BadRequestException('Category cannot be its own parent');
      }
      if (updateCategoryDto.parent) {
        await this.ensureParentExists(updateCategoryDto.parent);
      }
    }

    const payload: UpdateCategoryDto & { slug?: string } = {
      ...updateCategoryDto,
    };
    if (payload.slug) {
      payload.slug = payload.slug.trim().toLowerCase();
    }

    try {
      const category = await this.categoryModel
        .findByIdAndUpdate(id, payload, {
          new: true,
          runValidators: true,
        })
        .exec();
      if (!category) {
        throw new NotFoundException(`Category ${id} not found`);
      }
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

    const childCount = await this.categoryModel
      .countDocuments({ parent: id })
      .exec();
    if (childCount > 0) {
      throw new BadRequestException(
        'Cannot delete a category that still has subcategories',
      );
    }

    const category = await this.categoryModel.findByIdAndDelete(id).exec();
    if (!category) {
      throw new NotFoundException(`Category ${id} not found`);
    }
    return category;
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

  private slugify(value: string): string {
    return value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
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
