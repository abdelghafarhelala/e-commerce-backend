import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import {
  ImageSetItemSchemaDef,
  type ImageSetItem,
} from '../../uploads/image-set';

export type CategoryDocument = HydratedDocument<Category>;

@Schema({
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class Category {
  @Prop({ required: true, trim: true })
  name!: string;

  /** null: made before there were two names. Show `name` instead. */
  @Prop({ type: String, trim: true, default: null })
  nameAr!: string | null;

  @Prop({
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  })
  slug!: string;

  @Prop({ trim: true })
  description?: string;

  @Prop({ trim: true })
  descriptionAr?: string;

  @Prop({ trim: true })
  image?: string;

  /** The upload shown (Phase 7). image and imageSet are copies of it. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Upload', default: null })
  imageId!: Types.ObjectId | null;

  @Prop({ type: ImageSetItemSchemaDef, default: null })
  imageSet!: ImageSetItem | null;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: Category.name,
    default: null,
    index: true,
  })
  parent?: Types.ObjectId | null;
}

export const CategorySchema = SchemaFactory.createForClass(Category);
/** Phase 7 cleanup: "does any category still show this upload?" */
CategorySchema.index({ imageId: 1 });
