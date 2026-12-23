import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { AgeGroup, ListKind, type OptionValue } from '../option-lists';

export type AttributeDocument = HydratedDocument<Attribute>;

/** One size or color. Kept inside its attribute: a short list, read whole. */
const OptionValueSchemaDef = {
  key: { type: String, required: true },
  name: { type: String, required: true },
  nameAr: { type: String, required: true },
  order: { type: Number, required: true },
  hex: { type: String, default: null },
  ageGroup: { type: String, enum: AgeGroup, default: null },
  minHeightCm: { type: Number, default: null },
  maxHeightCm: { type: Number, default: null },
  _id: false,
} as const;

@Schema({
  timestamps: true,
  collection: 'attributes',
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class Attribute {
  @Prop({ required: true, unique: true, trim: true })
  name!: string;

  @Prop({
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  })
  slug!: string;

  /**
   * The attribute that holds THE list of sizes, or of colors. null: any other
   * one, with free text. Set by a migration and the seed, never by a request.
   */
  @Prop({ type: String, enum: ListKind, default: null })
  kind!: ListKind | null;

  /** In order. Empty for a free text attribute. */
  @Prop({ type: [OptionValueSchemaDef], default: [] })
  values!: OptionValue[];
}

export const AttributeSchema = SchemaFactory.createForClass(Attribute);
/** One list of sizes and one of colors, never two. */
AttributeSchema.index(
  { kind: 1 },
  { unique: true, partialFilterExpression: { kind: { $type: 'string' } } },
);
