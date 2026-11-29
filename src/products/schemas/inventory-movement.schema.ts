import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';
import { InventoryMovementType } from '../enums/inventory-movement-type.enum';
import { ProductVariant } from './product-variant.schema';

export type InventoryMovementDocument = HydratedDocument<InventoryMovement>;

@Schema({
  timestamps: true,
  collection: 'inventory_movements',
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class InventoryMovement {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: ProductVariant.name,
    required: true,
    index: true,
  })
  variant!: Types.ObjectId;

  @Prop({
    type: String,
    enum: InventoryMovementType,
    required: true,
  })
  type!: InventoryMovementType;

  @Prop({ required: true })
  quantity!: number;

  @Prop({ required: true, min: 0 })
  balanceAfter!: number;

  @Prop({ trim: true })
  reason?: string;

  @Prop({ trim: true })
  refType?: string;

  @Prop({ trim: true })
  refId?: string;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: User.name,
  })
  createdBy?: Types.ObjectId;
}

export const InventoryMovementSchema =
  SchemaFactory.createForClass(InventoryMovement);
