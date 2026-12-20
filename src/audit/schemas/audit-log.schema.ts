import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type AuditLogDocument = HydratedDocument<AuditLog>;

/** Decision 6: lines are kept 1 year, then MongoDB deletes them (TTL). */
export const AUDIT_KEEP_SECONDS = 365 * 24 * 60 * 60;

/** Who did it. `system` = no request (a queue job, a script). */
@Schema({ _id: false })
export class AuditActor {
  @Prop({ type: String, default: null })
  userId!: string | null;

  @Prop({ type: String, required: true })
  role!: string;

  @Prop({ type: String, default: null })
  ip!: string | null;
}

@Schema({ _id: false })
export class AuditTarget {
  /** product, variant, category, user, order, uploads */
  @Prop({ required: true })
  kind!: string;

  /** The thing's id (an order: its order number, what admins search by). */
  @Prop({ required: true })
  id!: string;
}

/**
 * One line per admin change: "who changed what, from what, to what, when"
 * (Phase 8, Step 7). APPEND-ONLY: the app never updates or deletes a line
 * (only the TTL index does, after a year). `createdAt` is "when".
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'audit_logs',
})
export class AuditLog {
  /** product.update, variant.update, inventory.adjust, user.update... */
  @Prop({ required: true })
  action!: string;

  @Prop({ type: AuditActor, required: true })
  actor!: AuditActor;

  @Prop({ type: AuditTarget, required: true })
  target!: AuditTarget;

  /** { price: { from, to } }, or facts like { quantity: -2 }. Never secrets. */
  @Prop({ type: MongooseSchema.Types.Mixed, default: undefined })
  changes?: Record<string, unknown>;

  /** The X-Request-Id of the request that made the change. */
  @Prop({ type: String, default: null })
  requestId!: string | null;

  createdAt!: Date;
}

export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);
// "The history of this product", newest first (cursor paging, Phase 6).
AuditLogSchema.index({
  'target.kind': 1,
  'target.id': 1,
  createdAt: -1,
  _id: -1,
});
// "Everything this admin did".
AuditLogSchema.index({ 'actor.userId': 1, createdAt: -1, _id: -1 });
// Everything, newest first; and the 1-year limit.
AuditLogSchema.index({ createdAt: -1, _id: -1 });
AuditLogSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: AUDIT_KEEP_SECONDS },
);
