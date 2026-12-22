import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bullmq';
import { Model, Types } from 'mongoose';
import { EVENTS_QUEUE } from '../jobs/queues';
import {
  OutboxMessage,
  OutboxMessageDocument,
  OutboxStatus,
} from './outbox-message.schema';

const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 10;

/**
 * The second half of the outbox pattern: moves committed rows into the
 * events queue. Runs every few seconds (one scheduler, see Step 6).
 *
 *   claim (atomic) -> queue.add(jobId = outbox_<id>) -> mark sent
 *
 * - Claiming with one findOneAndUpdate: two relays never take the same row.
 * - jobId from the row id: if we die after add() but before "sent", the
 *   retry adds the SAME job id again and BullMQ ignores the duplicate.
 * - The lease (lockedUntil): a relay that died doesn't block a row forever.
 *
 * MySQL: SELECT ... WHERE status='pending' LIMIT 100 FOR UPDATE SKIP LOCKED.
 */
@Injectable()
export class OutboxRelayService {
  private readonly logger = new Logger(OutboxRelayService.name);

  constructor(
    @InjectModel(OutboxMessage.name)
    private readonly outboxModel: Model<OutboxMessageDocument>,
    @InjectQueue(EVENTS_QUEUE) private readonly events: Queue,
  ) {}

  /** Returns how many rows were delivered to the queue. */
  async relayPending(now = new Date(), batch = 100): Promise<number> {
    await this.recoverExpiredLeases(now);

    let relayed = 0;
    while (relayed < batch) {
      const row = await this.claim(now);
      if (!row) {
        break;
      }
      try {
        await this.events.add(row.type, row.payload, {
          jobId: `outbox_${String(row._id)}`,
        });
        await this.outboxModel.updateOne(
          { _id: row._id, status: OutboxStatus.Processing },
          {
            status: OutboxStatus.Sent,
            sentAt: new Date(),
            lockedUntil: null,
            lastError: null,
          },
        );
        relayed++;
      } catch (error) {
        await this.release(row, error);
      }
    }
    return relayed;
  }

  private claim(now: Date) {
    return this.outboxModel
      .findOneAndUpdate(
        { status: OutboxStatus.Pending, availableAt: { $lte: now } },
        {
          $set: {
            status: OutboxStatus.Processing,
            lockedUntil: new Date(now.getTime() + LEASE_MS),
          },
          $inc: { attempts: 1 },
        },
        { sort: { availableAt: 1 }, returnDocument: 'after' },
      )
      .lean()
      .exec();
  }

  /** A relay died while holding these rows: give them back. */
  private async recoverExpiredLeases(now: Date) {
    const { modifiedCount } = await this.outboxModel.updateMany(
      { status: OutboxStatus.Processing, lockedUntil: { $lt: now } },
      { status: OutboxStatus.Pending, lockedUntil: null },
    );
    if (modifiedCount) {
      this.logger.warn(`recovered ${modifiedCount} outbox row(s)`);
    }
  }

  /** Redis was unreachable: try again later, then give up for a human. */
  private async release(
    row: { _id: Types.ObjectId; attempts: number; type: string },
    error: unknown,
  ) {
    const giveUp = row.attempts >= MAX_ATTEMPTS;
    const delayMs = Math.min(2 ** row.attempts * 1000, 10 * 60_000);
    await this.outboxModel.updateOne(
      { _id: row._id, status: OutboxStatus.Processing },
      {
        status: giveUp ? OutboxStatus.Failed : OutboxStatus.Pending,
        availableAt: new Date(Date.now() + delayMs),
        lockedUntil: null,
        lastError: String(error),
      },
    );
    this.logger.error(`outbox ${row.type} not queued: ${String(error)}`);
  }
}
