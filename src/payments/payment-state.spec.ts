import { canTransition, OrderStatus } from '../orders/order-state';
import {
  canMovePayment,
  PaymentStatus,
  paymentStatusesBefore,
} from './payment-state';

/** Phase 4, Step 2: both state machines, as tables. */
describe('payment state machine', () => {
  it('only moves forward', () => {
    expect(canMovePayment(PaymentStatus.Created, PaymentStatus.Pending)).toBe(
      true,
    );
    expect(canMovePayment(PaymentStatus.Pending, PaymentStatus.Succeeded)).toBe(
      true,
    );
    // A late "pending" after "succeeded" must never move it back.
    expect(canMovePayment(PaymentStatus.Succeeded, PaymentStatus.Pending)).toBe(
      false,
    );
    expect(
      canMovePayment(PaymentStatus.Refunded, PaymentStatus.Succeeded),
    ).toBe(false);
  });

  it('a success after expired/failed is accepted: the money is real (late payment)', () => {
    expect(canMovePayment(PaymentStatus.Expired, PaymentStatus.Succeeded)).toBe(
      true,
    );
    expect(canMovePayment(PaymentStatus.Failed, PaymentStatus.Succeeded)).toBe(
      true,
    );
  });

  it('lists the statuses a move may start from (used in update filters)', () => {
    expect(paymentStatusesBefore(PaymentStatus.Refunded)).toEqual([
      PaymentStatus.Succeeded,
    ]);
    expect(paymentStatusesBefore(PaymentStatus.Pending)).toEqual([
      PaymentStatus.Created,
    ]);
  });
});

describe('order state machine: awaiting_payment', () => {
  it('awaiting_payment goes to pending (paid) or cancelled (released)', () => {
    expect(
      canTransition(OrderStatus.AwaitingPayment, OrderStatus.Pending),
    ).toBe(true);
    expect(
      canTransition(OrderStatus.AwaitingPayment, OrderStatus.Cancelled),
    ).toBe(true);
    expect(
      canTransition(OrderStatus.AwaitingPayment, OrderStatus.Shipped),
    ).toBe(false);
  });
});
