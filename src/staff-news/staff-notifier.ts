import type { EmailParams } from '../emails/templates';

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

/** What somebody of the shop must act on. */
type StaffTemplate = 'new-order' | 'return-requested' | 'refund-needed';

/** One piece of news: which text, about what, and what stands in it. */
export type StaffNews = {
  [T in StaffTemplate]: {
    template: T;
    /** The order's or the return's number. */
    id: string;
    params: EmailParams<T>;
  };
}[StaffTemplate];

/**
 * One way to tell the staff: email, Telegram, WhatsApp later.
 *
 * To add one: a class with this method, and one line in jobs.module.ts. It
 * may be called twice for the same news (a job that is tried again), so
 * `template` and `id` must make sure that only one message leaves. No name,
 * mobile or address of the customer: these messages stand on a locked phone
 * and go through other companies.
 */
export interface StaffNotifier {
  tell(news: StaffNews): Promise<void>;
}

/** All of them: each is told. */
export const STAFF_NOTIFIERS = Symbol('STAFF_NOTIFIERS');
