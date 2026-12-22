import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { slugify } from '../common/text/slug';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { CreateAttributeDto } from './dto/create-attribute.dto';
import { UpdateAttributeDto } from './dto/update-attribute.dto';
import { Attribute, AttributeDocument } from './schemas/attribute.schema';

@Injectable()
export class AttributesService {
  constructor(
    @InjectModel(Attribute.name)
    private readonly attributeModel: Model<AttributeDocument>,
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
    const attribute = await this.attributeModel.findByIdAndDelete(id).exec();
    if (!attribute) {
      throw new NotFoundException(`Attribute ${id} not found`);
    }
    return attribute;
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
