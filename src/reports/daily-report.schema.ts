import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type DailyReportDocument = HydratedDocument<DailyReport>;

/** One row per business day. Unique `date`: rebuilding overwrites it. */
@Schema({ timestamps: true, collection: 'daily_reports' })
export class DailyReport {
  /** YYYY-MM-DD in `timezone`. */
  @Prop({ required: true, unique: true })
  date!: string;

  @Prop({ required: true })
  timezone!: string;

  /** The UTC range that day covers: [from, to). */
  @Prop({ type: Date, required: true })
  from!: Date;

  @Prop({ type: Date, required: true })
  to!: Date;

  @Prop({ required: true })
  orders!: number;

  /** Minor units (piasters). */
  @Prop({ required: true })
  revenue!: number;

  @Prop({ required: true })
  averageOrderValue!: number;

  @Prop({ type: [Object], default: [] })
  topProducts!: {
    product: Types.ObjectId;
    name: string;
    quantity: number;
    revenue: number;
  }[];

  @Prop({ type: [Object], default: [] })
  byGovernorate!: { governorate: string; orders: number; revenue: number }[];
}

export const DailyReportSchema = SchemaFactory.createForClass(DailyReport);
