import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AttributeDocument = HydratedDocument<Attribute>;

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
}

export const AttributeSchema = SchemaFactory.createForClass(Attribute);
