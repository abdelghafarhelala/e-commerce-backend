import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';
import {
  ImageSetItemSchemaDef,
  type ImageSetItem,
} from '../../uploads/image-set';

/** Where on the home page. */
export enum BannerPlace {
  /** The big one on top. One at a time: see banner-rules.ts. */
  Top = 'top',
  /** The cards under "for every occasion", beside each other. */
  Occasion = 'occasion',
}

/**
 * Where a tap leads. Never an address somebody typed: a wrong letter would be
 * a dead link on the first page, and it could lead to another site.
 */
export enum BannerLink {
  All = 'all',
  Newest = 'newest',
  Sale = 'sale',
  Summer = 'summer',
  Winter = 'winter',
  Newborn = 'newborn',
  Girls = 'girls',
  Boys = 'boys',
  Category = 'category',
  Search = 'search',
}

const text = { type: String, default: null };

/**
 * The pictures have no words in them: the words are here, in two languages.
 * null: the website leaves it out. (No indexes: a shop has a few of these.)
 */
@Schema({ collection: 'banners', timestamps: true })
export class Banner {
  @Prop({ type: String, enum: BannerPlace, required: true })
  place!: BannerPlace;

  @Prop({ required: true })
  titleAr!: string;

  @Prop({ required: true })
  titleEn!: string;

  /** The big banner's second line. */
  @Prop(text)
  secondAr!: string | null;

  @Prop(text)
  secondEn!: string | null;

  /** The small words under the title. */
  @Prop(text)
  noteAr!: string | null;

  @Prop(text)
  noteEn!: string | null;

  /** null: the website's own words, "shop now". */
  @Prop(text)
  buttonAr!: string | null;

  @Prop(text)
  buttonEn!: string | null;

  @Prop({ type: String, enum: BannerLink, required: true })
  linkTo!: BannerLink;

  /** Only for "category". */
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Category',
    default: null,
  })
  linkCategoryId!: Types.ObjectId | null;

  /** Only for "search". */
  @Prop(text)
  linkWords!: string | null;

  /** The big banner's picture for phones, or an occasion's only one. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  imageId!: Types.ObjectId;

  @Prop({ type: ImageSetItemSchemaDef, required: true })
  image!: ImageSetItem;

  /** The big banner's picture for computers. */
  @Prop({ type: MongooseSchema.Types.ObjectId, default: null })
  wideImageId!: Types.ObjectId | null;

  @Prop({ type: ImageSetItemSchemaDef, default: null })
  wideImage!: ImageSetItem | null;

  @Prop({ type: Date, default: null })
  startsAt!: Date | null;

  /** The first moment it is NOT shown. */
  @Prop({ type: Date, default: null })
  endsAt!: Date | null;

  @Prop({ default: true })
  isActive!: boolean;

  createdAt!: Date;
}

export const BannerSchema = SchemaFactory.createForClass(Banner);
