import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type OutboxMessageDocument = HydratedDocument<OutboxMessage>;

export enum OutboxStatus {
  Pending = 'pending',
  /** Claimed by a relay until `lockedUntil` (then it's up for grabs again). */
  Processing = 'processing',
  Sent = 'sent',
  /** Gave up after many attempts: a human must look. */
  Failed = 'failed',
}

/**
 * A side effect that MUST happen because of a committed change ("email the
 * customer: order paid"). Written in the same transaction as the change, so
 * both exist or neither does. OutboxRelayService moves pending rows into the
 * events queue and marks them sent; delivery is at-least-once, so every
 * handler must be idempotent.
 */
@Schema({ timestamps: true, collection: 'outbox' })
export class OutboxMessage {
  /** e.g. order.paid, order.refunded, payment.refund_failed */
  @Prop({ required: true })
  type!: string;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  payload!: Record<string, unknown>;

  @Prop({ type: String, enum: OutboxStatus, default: OutboxStatus.Pending })
  status!: OutboxStatus;

  @Prop({ default: 0 })
  attempts!: number;

  /** Don't try before this (retry backoff). */
  @Prop({ type: Date, default: () => new Date() })
  availableAt!: Date;

  /** Optional "only once ever" key, e.g. order.paid:ORD-2026-000001. */
  @Prop({ type: String })
  dedupeKey?: string;

  /** The lease: a relay owns this row until then. Expired = relay died. */
  @Prop({ type: Date, default: null })
  lockedUntil!: Date | null;

  @Prop({ type: Date, default: null })
  sentAt!: Date | null;

  @Prop({ type: String, default: null })
  lastError!: string | null;
}

export const OutboxMessageSchema = SchemaFactory.createForClass(OutboxMessage);
OutboxMessageSchema.index({ status: 1, availableAt: 1 }); // the worker's query
OutboxMessageSchema.index(
  { dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } },
);
