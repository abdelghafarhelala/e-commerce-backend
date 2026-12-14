import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';
import { Governorate } from '../governorates';

export type AddressDocument = HydratedDocument<Address>;

@Schema({
  timestamps: true,
  collection: 'addresses',
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class Address {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: User.name,
    required: true,
    index: true,
  })
  user!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 100 })
  fullName!: string;

  @Prop({ required: true, trim: true })
  phone!: string;

  @Prop({ type: String, enum: Governorate, required: true })
  governorate!: Governorate;

  @Prop({ required: true, trim: true, maxlength: 100 })
  city!: string;

  @Prop({ required: true, trim: true, maxlength: 200 })
  street!: string;

  @Prop({ trim: true, maxlength: 50 })
  building?: string;

  @Prop({ trim: true, maxlength: 20 })
  floor?: string;

  @Prop({ trim: true, maxlength: 20 })
  apartment?: string;

  @Prop({ trim: true, maxlength: 200 })
  landmark?: string;

  @Prop({ default: false })
  isDefault!: boolean;
}

export const AddressSchema = SchemaFactory.createForClass(Address);

// "At most ONE default address per user", enforced by the database itself:
// the index only contains documents where isDefault is true, and it's unique
// per user. A race that tries to create a second default gets E11000.
AddressSchema.index(
  { user: 1 },
  {
    unique: true,
    partialFilterExpression: { isDefault: true },
    name: 'one_default_address_per_user',
  },
);
