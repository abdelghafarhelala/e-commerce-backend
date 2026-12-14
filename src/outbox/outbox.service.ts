import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model } from 'mongoose';
import { OutboxMessage, OutboxMessageDocument } from './outbox-message.schema';

@Injectable()
export class OutboxService {
  constructor(
    @InjectModel(OutboxMessage.name)
    private readonly outboxModel: Model<OutboxMessageDocument>,
  ) {}

  /**
   * Records a side effect to perform. `session` is REQUIRED on purpose: an
   * outbox row outside the transaction of its change is the dual-write
   * problem all over again.
   */
  async add(
    type: string,
    payload: Record<string, unknown>,
    session: ClientSession,
    dedupeKey?: string,
  ): Promise<void> {
    await this.outboxModel.create([{ type, payload, dedupeKey }], { session });
  }
}
