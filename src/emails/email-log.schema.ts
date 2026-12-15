import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type EmailLogDocument = HydratedDocument<EmailLog>;

/**
 * One row per email actually sent. Queues deliver AT LEAST once (a worker can
 * send, then die before saying "done"), so the consumer checks this first.
 */
@Schema({ collection: 'email_log' })
export class EmailLog {
  /** e.g. order-paid:ORD-2026-000001 */
  @Prop({ required: true, unique: true })
  key!: string;

  @Prop({ required: true })
  to!: string;

  @Prop({ required: true })
  template!: string;

  @Prop({ type: Date, required: true })
  sentAt!: Date;
}

export const EmailLogSchema = SchemaFactory.createForClass(EmailLog);
