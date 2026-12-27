import type { ModuleRef } from '@nestjs/core';
import type { PaymentEvent, ProviderName } from '../payments/payment-provider';

/**
 * PaymentEventsService, for the two services that ask for refunds. It needs
 * them as well, so they look it up by this name instead of importing it.
 */
export const REFUND_NEWS = Symbol('REFUND_NEWS');

interface RefundNews {
  handle(
    provider: ProviderName,
    event: PaymentEvent,
    payload: unknown,
  ): Promise<unknown>;
}

/**
 * The provider's answer to a refund already says that it is done: processed
 * like its webhook, which may still come (the same event: ignored then).
 */
export async function tellRefund(
  moduleRef: ModuleRef,
  provider: ProviderName,
  event: PaymentEvent | undefined,
): Promise<void> {
  if (!event) return;
  await moduleRef
    .get<RefundNews>(REFUND_NEWS, { strict: false })
    .handle(provider, event, { source: 'answer to a refund', event });
}
