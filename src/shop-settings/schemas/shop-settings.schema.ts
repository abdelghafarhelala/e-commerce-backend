import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ShopSettingsDocument = HydratedDocument<ShopSettings>;

/** Who pays the courier when something comes back. */
export enum ReturnShipping {
  Customer = 'customer',
  Shop = 'shop',
}

/** There is one shop, so there is one document, with this id. */
export const SHOP_SETTINGS_ID = 'shop';

const text = { type: String, default: null };

/**
 * What the owner changes without a programmer. One small document, always read
 * whole. null: the website doesn't show it. The DTO, the only way in, checks
 * every value. (Return days are in the delivery settings, by governorate.)
 */
@Schema({ collection: 'shop_settings', timestamps: true })
export class ShopSettings {
  @Prop({ type: String, default: SHOP_SETTINGS_ID })
  _id!: string;

  /** Only digits, with the country: 201012345678. */
  @Prop(text)
  whatsapp!: string | null;

  /** The number to call, as people write it: 01012345678, or 19123. */
  @Prop(text)
  phone!: string | null;

  @Prop(text)
  email!: string | null;

  /** When somebody answers. */
  @Prop(text)
  hoursAr!: string | null;

  @Prop(text)
  hoursEn!: string | null;

  @Prop(text)
  facebook!: string | null;

  @Prop(text)
  instagram!: string | null;

  @Prop(text)
  tiktok!: string | null;

  /** One line on top of every page. */
  @Prop(text)
  announcementAr!: string | null;

  @Prop(text)
  announcementEn!: string | null;

  @Prop({
    type: String,
    enum: ReturnShipping,
    default: ReturnShipping.Customer,
  })
  returnShipping!: ReturnShipping;

  /** The shop's own rules for returns, one on each line. */
  @Prop(text)
  returnRulesAr!: string | null;

  @Prop(text)
  returnRulesEn!: string | null;

  /** Piasters for wrapping an order as a gift. null: we don't do it. */
  @Prop({ type: Number, default: null, min: 0 })
  giftWrapPrice!: number | null;
}

export const ShopSettingsSchema = SchemaFactory.createForClass(ShopSettings);
