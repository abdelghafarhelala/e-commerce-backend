import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model } from 'mongoose';
import type { PaymentEvent } from '../payments/payment-provider';
import {
  WebhookEvent,
  WebhookEventDocument,
  WebhookEventResult,
} from '../payments/schemas/webhook-event.schema';

export interface EventOutcome {
  result: WebhookEventResult | 'duplicate';
  note: string | null;
}

/**
 * What a provider event MEANS for our payments and orders.
 * Webhooks and reconciliation both come through here (one path).
 */
@Injectable()
export class PaymentEventsService {
  constructor(
    @InjectModel(WebhookEvent.name)
    private readonly eventModel: Model<WebhookEventDocument>,
  ) {}

  /** A request with a bad signature: keep it (attack detection), do nothing. */
  async recordRejected(provider: string, payload: unknown, note: string) {
    await this.eventModel.create({
      provider,
      eventId: `rejected:${randomUUID()}`,
      payload,
      signatureValid: false,
      processedAt: new Date(),
      result: WebhookEventResult.Rejected,
      note,
    });
  }

  async handle(
    provider: string,
    event: PaymentEvent,
    payload: unknown,
  ): Promise<EventOutcome> {
    await this.eventModel.create({ provider, eventId: event.eventId, payload });
    return { result: WebhookEventResult.Ignored, note: 'not processed yet' };
  }
}
