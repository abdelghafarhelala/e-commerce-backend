# Background jobs, emails, reports (Phase 5)

Slow or unreliable work runs **outside the HTTP request**, in BullMQ queues on Redis. Guide: [phase-5-background-jobs.md](./phase-5-background-jobs.md).

## Where the code is

| Path | What |
|------|------|
| [`src/jobs/queues.ts`](../src/jobs/queues.ts) | Queue names (`emails`, `events`, `maintenance`), `APP_ROLE`, `REDIS_CLIENT`, `toJobId()` (BullMQ ids can't contain `:`) |
| [`src/jobs/queues.module.ts`](../src/jobs/queues.module.ts) | Global: Redis connection, every queue, default job options (6 attempts, exponential backoff with jitter, a week of history, failed jobs kept), a plain Redis client, `RateLimiterService` |
| [`src/jobs/job-processor.ts`](../src/jobs/job-processor.ts) | Base class of every processor: workers are declared `autorun: false` and started only when `APP_ROLE` is `worker` or `all`; logs dead letters (final failure) |
| [`src/jobs/events.processor.ts`](../src/jobs/events.processor.ts) | Domain events from the outbox → effects (emails, admin alerts, password reset links) |
| [`src/jobs/maintenance.processor.ts`](../src/jobs/maintenance.processor.ts) | Scheduled tasks, `concurrency: 1` |
| [`src/jobs/schedules.service.ts`](../src/jobs/schedules.service.ts) | Every schedule, upserted into Redis at startup (job schedulers); removes schedules no longer in the code |
| [`src/jobs/admin-jobs.controller.ts`](../src/jobs/admin-jobs.controller.ts) | Admin: queue counts, failed jobs (dead letters), retry |
| [`src/jobs/queue-dashboard.ts`](../src/jobs/queue-dashboard.ts) | Bull Board at `/admin/queues` (basic auth) |
| [`src/outbox/outbox-relay.service.ts`](../src/outbox/outbox-relay.service.ts) | Outbox rows → `events` queue |
| [`src/emails/`](../src/emails) | `EmailSender` port (SMTP / Brevo web API / fake), templates, `EmailsService.enqueue`, `EmailProcessor`, `email_log`, `AdminAlertsService` |
| [`src/auth/password-reset.service.ts`](../src/auth/password-reset.service.ts) | Forgot / reset password |
| [`src/reports/`](../src/reports) | Daily sales report, time-zone day ranges, admin report endpoints |
| [`src/worker.ts`](../src/worker.ts) | Worker process entry point (no HTTP) |

## Processes

| `APP_ROLE` | Started with | Does |
|------------|--------------|------|
| `all` (default) | `npm run start:dev` | HTTP + jobs in one process (local development) |
| `api` | `npm run start:prod` | HTTP only; adds jobs, never runs them |
| `worker` | `npm run start:worker` / `start:worker:dev` | Jobs + schedules only, no HTTP. `main.ts` refuses to start with this role |

Both entry points call `enableShutdownHooks()`: on `SIGTERM` the workers stop taking jobs, finish the running ones, then close. A hard kill leaves a job "active" until its lock expires; BullMQ then treats it as stalled and another worker runs it again.

## Queues

| Queue | Job names | Added by |
|-------|-----------|----------|
| `events` | outbox types (`order.placed`, `order.paid`, `order.shipped`, `order.refund_needed`, `order.refunded`, `order.late_payment_refunded`, `stock.low`, `auth.password_changed`) + `auth.password_reset_requested` | the outbox relay (job id `outbox_<rowId>`); forgot-password directly |
| `emails` | `send` `{ key, to, template, params }` | `EmailsService.enqueue` (job id = key) |
| `maintenance` | `outbox-relay`, `release-expired-payments`, `reconcile-payments`, `daily-sales-report`, `check-product-summaries` (Phase 6), `clean-uploads` (Phase 7) | the schedules |
| `images` | `process` `{ uploadId }` (Phase 7, see [12-files.md](./12-files.md)) | `POST /admin/uploads/:id/complete` (job id `upload_<id>`) |

### Schedules (stored once in Redis)

| Id | When |
|----|------|
| `outbox-relay` | every 5 s |
| `release-expired-payments` | every minute |
| `reconcile-payments` | every 5 minutes |
| `daily-sales-report` | 02:00 in `REPORT_TIMEZONE` (`Africa/Cairo`) |
| `check-product-summaries` | 03:30 shop time (Phase 6) |
| `clean-uploads` | 04:00 shop time (Phase 7: unused uploads) |

Registered only when `JOBS_ENABLED` isn't `false` and the role isn't `api`. Tests set `JOBS_ENABLED=false` and add jobs or call the services directly.

## Delivery guarantees

- **Outbox → queue:** claim one row with `findOneAndUpdate` (status `pending` → `processing`, lease `lockedUntil` = now + 60 s), `queue.add` with job id `outbox_<id>`, then mark `sent`. Expired leases go back to `pending`; a re-added job with the same id is ignored by BullMQ. If Redis is down, the row goes back to `pending` with backoff and becomes `failed` after 10 attempts.
- **At least once:** any job can run twice. The email consumer checks `email_log` (unique `key`) before sending and writes it after.
- **Retries:** 6 attempts, delay `JOB_BACKOFF_MS` doubling each time (±20% jitter). `PermanentEmailError` (SMTP 5xx, or Brevo's `400 invalid_parameter`) and unknown event / task names throw `UnrecoverableError`: no retries.
- **Dead letters:** jobs out of attempts stay in their queue's failed set (`removeOnFail: false`), are logged as `DEAD LETTER …`, and are listed and retried through the admin endpoints.

## Collections

- `outbox`: new fields `status: processing`, `lockedUntil`, `sentAt`, `lastError`.
- `email_log`: `{ key (unique), to, template, sentAt }`.
- `one_time_tokens` (Phase 8; was `password_resets`): `{ user, purpose: password_reset | email_verification, tokenHash (unique, SHA-256), email, expiresAt (TTL index), usedAt }`. Shared with email verification, see [13-security.md](./13-security.md).
- `daily_reports`: `{ date (unique, YYYY-MM-DD), timezone, from, to, orders, revenue, averageOrderValue, topProducts[], byGovernorate[] }`.

## Emails

Templates in [`templates.ts`](../src/emails/templates.ts) return `{ subject, text, html }`. Every user value is HTML-escaped. Money is shown from piasters (`123450` → `1,234.50 EGP`).

**Customers read Egyptian Arabic**, right to left, like the website. Emails for the staff stay in English, like the dashboard.

**Links to the order.** Each email about an order has a button to its page: `PAYMENT_RETURN_URL` + `?order=…` for an account (she logs in), or `#k=…` for a guest. That last one has the secret key of her order in it, so [`order-links.service.ts`](../src/emails/order-links.service.ts) looks it up **just before sending**. It is never in a queue job, because jobs stay in Redis for days. Without `PAYMENT_RETURN_URL` the emails have no button.

| Template | Sent when | To |
|----------|-----------|----|
| `order-confirmed` | `order.placed`, **COD only** (card orders are confirmed by their payment) | customer |
| `order-paid` | `order.paid` | customer |
| `order-shipped` | `order.shipped` (an admin sets the status) | customer |
| `refund-needed` | `order.refund_needed`: she cancelled an order that was paid | admins |
| `order-refunded` | `order.refunded` | customer |
| `late-payment-refunded` | `order.late_payment_refunded` | customer |
| `low-stock` | `stock.low` | admins |
| `password-reset` | `auth.password_reset_requested` (sent directly from the events job: the link is never in a queue) | user |
| `password-changed` | `auth.password_changed` | user |
| `daily-report` | nightly report | admins |

Admins = `ADMIN_ALERT_EMAILS`, or every admin when it's empty (not blocked or deleted ones). Locally, `EMAIL_TRANSPORT=smtp` sends to **Mailpit**: open http://localhost:8025. Hosts that block SMTP use `EMAIL_TRANSPORT=brevo` ([`brevo-email.sender.ts`](../src/emails/brevo-email.sender.ts)): the same emails, sent as an HTTPS request.

## Low-stock alerts

Inside the checkout transaction, after the atomic stock `$inc`: if `before > lowStockThreshold >= after`, an outbox `stock.low` row `{ variantId, sku, name, stock, threshold }` is written. Selling further below sends nothing. Restocking above the threshold re-arms it. (Only checkout sales trigger it.)

## Daily report

Sales = orders **created** in the business day `[from, to)` (computed in `REPORT_TIMEZONE`, DST-safe, see [`time-zone.ts`](../src/reports/time-zone.ts)) that aren't `cancelled` or `awaiting_payment`. Revenue and averages are in piasters. Top 10 products by revenue, totals per governorate. Upserted by date: rebuilding replaces the day.

## Endpoints

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| POST | `/auth/forgot-password` | public | `{ email }` → always `200`, same body. `429 TOO_MANY_REQUESTS` after 10 requests per IP per hour. Max 3 emails per address per hour (silently) |
| POST | `/auth/reset-password` | public | `{ token, newPassword (8-72) }` → `200`; `400 RESET_TOKEN_INVALID` (unknown, used, expired, or replaced by a newer link) |
| GET | `/admin/jobs` | admin | `[{ queue, waiting, active, delayed, failed, completed }]` |
| GET | `/admin/jobs/failed` | admin | dead letters, newest first, `?page=&limit=&queue=&search=` (≤ 100) → `{ data, page, totalPages }`, each `{ queue, id, name, data, attemptsMade, failedReason, failedAt, createdAt }` |
| GET | `/admin/jobs/failed/counts` | admin | `?search=` → `{ total, byQueue }` |
| GET | `/admin/jobs/:queue/:id` | admin | one job |
| POST | `/admin/jobs/:queue/:id/retry` | admin | `200`; `409 JOB_NOT_FAILED`; `404` unknown queue/job. Written in the audit log |
| DELETE | `/admin/jobs/:queue/:id` | admin | takes a failed job off the list: its work is never done. `409 JOB_NOT_FAILED`. Written in the audit log |
| GET | `/admin/reports/daily/:date` | admin | stored report; `404` if not built; `400` bad date |
| POST | `/admin/reports/daily/:date` | admin | builds / rebuilds now → `201` report |
| GET | `/admin/overview` | admin | the dashboard's home page: today, yesterday (same rules as the report, counted live), orders to confirm, sizes running low |
| GET | `/admin/overview/charts?days=30` | admin | its charts, over the last 7, 30 or 90 days: sales by day, orders by status, best sellers, governorates |
| GET | `/admin/queues` | basic auth (`admin` / `QUEUE_DASHBOARD_PASSWORD`) | Bull Board; not mounted without the password |

## Flutter contract

- **Forgot password:** `POST /auth/forgot-password { email }` → always show *"If an account exists for this email, we've sent a reset link."* On `429`: *"Too many attempts, try again later."*
- **Reset:** the email link is `PASSWORD_RESET_URL?token=…` (web page or app deep link). Send `POST /auth/reset-password { token, newPassword }`:
  - `200` → *"Password changed. Please log in."* Every device is logged out (refresh tokens are revoked; access tokens expire on their own).
  - `400 RESET_TOKEN_INVALID` → *"This link has expired. Request a new one."*
  - `400` validation → password must be 8-72 characters.
- **Admin dashboard:** a "Jobs" screen can show `GET /admin/jobs` counts and `GET /admin/jobs/failed` with a Retry button; a "Reports" screen reads `GET /admin/reports/daily/:date`.
