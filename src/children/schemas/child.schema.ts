import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';
import type { Height } from '../sizing';

export type ChildDocument = HydratedDocument<Child>;

/**
 * A child of a customer, to find the right size. On purpose nothing more than
 * a first name, a birthday and heights: never a photo, and not even "boy or
 * girl". The staff can not read it. Deleted with the account.
 */
@Schema({ timestamps: true, collection: 'children' })
export class Child {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: User.name,
    required: true,
    index: true,
  })
  user!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 30 })
  name!: string;

  /** "2026-04-20": a day, not a moment, so no timezone can move it. */
  @Prop({ required: true })
  birthday!: string;

  /** Old ones first, one for each day at most. */
  @Prop({
    type: [{ on: String, cm: Number, _id: false }],
    default: [],
  })
  heights!: Height[];
}

export const ChildSchema = SchemaFactory.createForClass(Child);
