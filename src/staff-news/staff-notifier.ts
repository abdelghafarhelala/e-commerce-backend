/** What the shop's own people hear about a new order. */
export interface NewOrderNews {
  orderNumber: string;
  /** Piasters. */
  total: number;
  isCash: boolean;
  governorate: string;
  items: { name: string; quantity: number }[];
  /** The order in the dashboard. null: we don't know its address. */
  link: string | null;
}

/**
 * One way to tell the staff: email today, WhatsApp or Telegram later.
 *
 * To add one: a class with this method, and one line in jobs.module.ts. It
 * may be called twice for the same order (a job that is tried again), so
 * `orderNumber` must make sure that only one message leaves. No name, mobile
 * or address of the customer: these messages stand on a locked phone and go
 * through other companies.
 */
export interface StaffNotifier {
  newOrder(news: NewOrderNews): Promise<void>;
}

/** All of them: each is told. */
export const STAFF_NOTIFIERS = Symbol('STAFF_NOTIFIERS');
