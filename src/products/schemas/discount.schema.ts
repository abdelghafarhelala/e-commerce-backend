import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { integerMinorUnits } from '../../common/validators/money';
import { DiscountType } from '../enums/discount-type.enum';

/** `discount: { type, value }` on products and variants (Phase 9, Step 5). */
@Schema({ _id: false })
export class DiscountDoc {
  @Prop({ type: String, enum: DiscountType, required: true })
  type!: DiscountType;

  /** Percentage (1-100) or amount in minor units. */
  @Prop({ type: Number, required: true, min: 0, validate: integerMinorUnits })
  value!: number;
}

export const DiscountSchema = SchemaFactory.createForClass(DiscountDoc);
