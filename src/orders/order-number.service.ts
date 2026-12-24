import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Counter, CounterDocument } from './schemas/counter.schema';

const PREFIX = { order: 'ORD', return: 'RET' } as const;

/**
 * ORD-2026-000123 from an atomic counter ($inc + upsert): two parallel
 * checkouts can never get the same number. A new counter starts each year.
 *
 * DECISION: this runs OUTSIDE the checkout transaction.
 * - Inside: a failed checkout rolls its number back (no gaps), but every
 *   checkout writes the SAME document, so parallel checkouts conflict and
 *   retry: the counter becomes a hot spot that limits orders per second.
 * - Outside (chosen): no contention, but a failed checkout "burns" a number,
 *   so there can be gaps (...122, 124...). Harmless for ORDER numbers.
 *   (Tax INVOICE numbers that must have no gaps would be a separate
 *   sequence, assigned when the invoice is issued.)
 *
 * Note: sequential numbers reveal sales volume to anyone who orders twice.
 * Acceptable here; some shops add a random part instead.
 */
@Injectable()
export class OrderNumberService {
  constructor(
    @InjectModel(Counter.name)
    private readonly counterModel: Model<CounterDocument>,
  ) {}

  async next(
    now = new Date(),
    /** Returns count for themselves: RET-2026-000123. */
    of: keyof typeof PREFIX = 'order',
  ): Promise<string> {
    const year = now.getUTCFullYear();
    const counter = await this.counterModel
      .findOneAndUpdate(
        { _id: `${of}-${year}` },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .exec();
    return `${PREFIX[of]}-${year}-${String(counter.seq).padStart(6, '0')}`;
  }
}
