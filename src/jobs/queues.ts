/** Every queue of the app. One Redis, separate lists per kind of work. */
export const EMAILS_QUEUE = 'emails';
/** Domain events from the outbox (order.paid, stock.low, ...). */
export const EVENTS_QUEUE = 'events';
/** Scheduled housekeeping (payment deadline, reconciliation, reports...). */
export const MAINTENANCE_QUEUE = 'maintenance';
/** Checking uploaded images and making their WebP sizes (Phase 7). */
export const IMAGES_QUEUE = 'images';

export const ALL_QUEUES = [
  EMAILS_QUEUE,
  EVENTS_QUEUE,
  MAINTENANCE_QUEUE,
  IMAGES_QUEUE,
] as const;
export type QueueName = (typeof ALL_QUEUES)[number];

/** api: HTTP only. worker: jobs only. all: both (local development). */
export type AppRole = 'api' | 'worker' | 'all';
export const APP_ROLE = Symbol('APP_ROLE');

/**
 * BullMQ job ids can't contain ":" (it separates Redis key parts), but our
 * idempotency keys do (order.paid:ORD-2026-000001).
 */
export const toJobId = (key: string) => key.replace(/:/g, '_');

/** A plain Redis client (rate limits). Queues have their own connections. */
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');
