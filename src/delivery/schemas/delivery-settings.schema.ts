import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import type { Governorate } from '../../addresses/governorates';
import { integerMinorUnits } from '../../common/validators/money';

export type DeliverySettingsDocument = HydratedDocument<DeliverySettings>;

/** Delivery to one governorate. */
export interface DeliveryPlace {
  /** Minor units (piasters). */
  fee: number;
  /** Days until it arrives, both or none. null: we promise nothing. */
  minDays: number | null;
  maxDays: number | null;
  /** Days to exchange or return, from the day it arrives. null: we say nothing. */
  returnDays: number | null;
  /** false: we don't deliver there (now). */
  isActive: boolean;
}

/** There is one shop, so there is one document, with this id. */
export const DELIVERY_ID = 'delivery';

/**
 * What delivery costs, edited in the dashboard. One small document (never more
 * than 27 places) and always read whole. A governorate that isn't in it costs
 * SHIPPING_FEE.
 */
@Schema({ collection: 'delivery_settings', timestamps: true, minimize: false })
export class DeliverySettings {
  @Prop({ type: String, default: DELIVERY_ID })
  _id!: string;

  /** Free from this much after the coupon, everywhere. null: never free. */
  @Prop({ type: Number, default: null, min: 0, validate: integerMinorUnits })
  freeFrom!: number | null;

  /** By governorate. Checked by the DTO, the only way in. */
  @Prop({ type: Object, default: {} })
  places!: Partial<Record<Governorate, DeliveryPlace>>;
}

export const DeliverySettingsSchema =
  SchemaFactory.createForClass(DeliverySettings);
