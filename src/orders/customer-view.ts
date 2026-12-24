import type { OrderDocument, StatusChange } from './schemas/order.schema';

/**
 * An order as its customer may see it. The history keeps what changed and
 * when; who of the staff did it, and the reason they typed, stay with us.
 */
export function customerView(order: OrderDocument): Record<string, unknown> {
  const { statusHistory, ...rest } = order.toJSON() as unknown as Record<
    string,
    unknown
  > & {
    statusHistory: StatusChange[];
  };
  return {
    ...rest,
    statusHistory: statusHistory.map(({ from, to, at }) => ({ from, to, at })),
  };
}
