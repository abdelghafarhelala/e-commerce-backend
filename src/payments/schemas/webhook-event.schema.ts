import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type WebhookEventDocument = HydratedDocument<WebhookEvent>;

export enum WebhookEventResult {
  /** Changed a payment (and maybe the order). */
  Processed = 'processed',
  /** Valid, but nothing to do (stale / out-of-order event). */
  Ignored = 'ignored',
  /** Needs a human: wrong amount, unknown payment, paid twice... */
  Flagged = 'flagged',
  /** Bad signature: never processed. Kept to spot attacks. */
  Rejected = 'rejected',
}

/**
 * Every webhook we received, raw. Answers "did the provider tell us this
 * order was paid, and when?" with the exact payload. The unique index on
 * {provider, eventId} is what makes processing happen ONCE.
 */
@Schema({ timestamps: true, collection: 'webhook_events' })
export class WebhookEvent {
  @Prop({ required: true })
  provider!: string;

  @Prop({ required: true })
  eventId!: string;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  payload!: unknown;

  @Prop({ default: true })
  signatureValid!: boolean;

  @Prop({ type: Date, default: null })
  processedAt!: Date | null;

  @Prop({ type: String, enum: WebhookEventResult, default: null })
  result!: WebhookEventResult | null;

  @Prop({ type: String, default: null })
  note!: string | null;
}

export const WebhookEventSchema = SchemaFactory.createForClass(WebhookEvent);
WebhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
WebhookEventSchema.index({ result: 1, createdAt: -1 }); // "show flagged events"
