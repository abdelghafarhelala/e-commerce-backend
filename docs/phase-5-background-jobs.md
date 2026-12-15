# Phase 5: Background jobs and queues

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 4](./phase-4-payments.md) merged: its **outbox** rows (`order.paid`, `order.refunded`, …) are waiting for a worker, and its two `@Cron` jobs (payment deadline, reconciliation) run on every server.

## Why we need this phase

So far, everything happens **inside the HTTP request** or in a `@Cron` timer inside the API process. That works on one laptop. It stops working the day you have real traffic, real emails, or a second server:

| Problem | What goes wrong in real life | What we do |
|---|---|---|
| Sending an email takes 2–4 s (or times out) | `POST /checkout` becomes slow; if the email provider is down, checkout **fails** although the order is fine | Put the email in a **queue**; the request only records "send it" |
| The email provider fails for 10 minutes | The email is lost forever | **Retries with exponential backoff**, then a **dead-letter** list a human can replay |
| A job runs twice (worker crashed after sending, before saying "done") | The customer gets 2 "order confirmed" emails, or 2 refunds | **Idempotent jobs**: a unique key per side effect |
| Phase 4's outbox rows | They pile up in `outbox`; nothing sends them | An **outbox relay**: moves rows into the queue, safely, with crash recovery |
| The deadline `@Cron` runs on 3 servers at once | 3× the work, 3× the log noise, races on the same orders | **One scheduler** (BullMQ job schedulers), or a **distributed lock** |
| A deploy restarts the server in the middle of a job | Half-done work, a job stuck "active" forever | **Graceful shutdown** + **stalled job** recovery |
| Slow work competes with HTTP requests | A heavy report makes the API slow for shoppers | A separate **worker process**, scaled on its own |
| "Did the confirmation email go out?" | Nobody can answer | Job history, an admin **queue dashboard**, and an `email_log` |

**Scope:** BullMQ on the Redis you already run (Phase 0), a worker process, the outbox relay, emails (order paid, refunded, password reset), low-stock alerts, the payment jobs moved to the queue, a nightly sales report, graceful shutdown, and an admin queue dashboard. Real push notifications/SMS are later phases; the same pattern applies.

---

## Order of work

```
Step 0  Branch, Redis, packages, config, a mail catcher        ~half day
Step 1  The first queue: email, with an EmailSender port       ~1 day
Step 2  API vs worker process                                   ~half day
Step 3  Outbox relay (Phase 4's rows finally get sent)          ~1 day
Step 4  Retries, backoff, permanent errors, dead letters        ~1 day
Step 5  Idempotent consumers (at-least-once, again)             ~half day
Step 6  Scheduled jobs on many servers (deadline, reconcile)    ~1 day
Step 7  Low-stock alerts (react to a crossing, not every sale)  ~half day
Step 8  Password reset (a real feature that needs email)        ~1 day
Step 9  Nightly sales report (time zones!)                      ~half day
Step 10 Graceful shutdown and stalled jobs                      ~half day
Step 11 Queue dashboard and observability                       ~half day
```

Same rule as always: **test first, watch it fail, then make it pass.** Tests use real Redis (a separate database number) and a **fake email sender** that records emails instead of sending them.

---

## Step 0: Branch, Redis, packages, config

```bash
git checkout master && git pull
git checkout -b phase-5/queues
npm run db:up && npm run test:e2e     # everything green before you start
npm i @nestjs/bullmq bullmq nodemailer
npm i -D @types/nodemailer
```

`@nestjs/bullmq` supports Nest 10–12 and BullMQ 3–6, so it works with this project's mixed v11/v12 Nest packages.

### A mail catcher for local development
Add **Mailpit** to `docker-compose.yml`: a fake SMTP server with a web inbox. Every email the app sends locally lands there, so you can **see** it, and none reach real people.

```yaml
  mailpit:
    image: axllent/mailpit
    ports: ["1025:1025", "8025:8025"]   # SMTP, web UI at http://localhost:8025
```

### Config (validated at startup)
```env
REDIS_URL=redis://localhost:6379          # already there since Phase 0
APP_ROLE=all                              # api | worker | all  (Step 2)
EMAIL_TRANSPORT=smtp                      # smtp | fake   (tests use fake)
SMTP_URL=smtp://localhost:1025            # Mailpit locally; a provider in production
EMAIL_FROM="Shop <no-reply@shop.test>"
ADMIN_ALERT_EMAILS=admin@shop.test        # low stock, daily report, dead letters
REPORT_TIMEZONE=Africa/Cairo              # Step 9
```
Tests: `REDIS_URL=redis://localhost:6379/15` (database 15, flushed by the test helper) and `EMAIL_TRANSPORT=fake`, forced in `test/setup-env.ts` like `PAYMENT_PROVIDER` in Phase 4. **Tests never depend on your `.env`.**

---

## Step 1: The first queue: email

### Why not just `await mailer.send()` in the service?
- The request waits for the mail server (seconds).
- If the mail server is down, **your** endpoint fails, although the order is fine.
- If it fails, nothing retries it.

### The shape
```
HTTP request ──► add job "send-email" ──► Redis ──► worker ──► EmailSender (SMTP / fake)
   (fast)          (milliseconds)                     (retries if it fails)
```

1. An **`EmailSender` port** (same idea as `PaymentProvider` in Phase 4): `send({ to, subject, html, text })`. Adapters: `SmtpEmailSender` (nodemailer → Mailpit locally) and `FakeEmailSender` (keeps sent emails in memory for tests).
2. A queue `emails` registered with `BullModule.registerQueue({ name: 'emails' })`.
3. A processor:
   ```ts
   @Processor('emails')
   export class EmailProcessor extends WorkerHost {
     async process(job: Job<EmailJob>) { /* render template, send */ }
   }
   ```
4. Templates as plain functions (`orderPaidEmail(order) → { subject, html, text }`). Always send a **text** version too; some clients only show it.

### What goes in a job
**Ids, not objects.** Put `{ orderNumber }` in the job, not the whole order. The worker re-reads the order when it runs, so it never sends stale data (the job may run minutes later, after a status change). Jobs also live in Redis memory: keep them small.

### Test
- Add a job, wait for it to complete (a small `waitForJob(queue, jobId)` test helper using `job.waitUntilFinished(queueEvents)`), check `FakeEmailSender.sent` has 1 email with the order number in the subject.

---

## Step 2: API process vs worker process

One codebase, two ways to start it:

```
src/main.ts     → HTTP API (controllers). Adds jobs, never processes them (APP_ROLE=api)
src/worker.ts   → NestFactory.createApplicationContext(WorkerModule): no HTTP server,
                  only processors and schedulers (APP_ROLE=worker)
APP_ROLE=all    → both in one process (local dev convenience)
```

Why separate them in production:
- A heavy job (the nightly report) can't slow down shoppers' requests.
- You scale them **independently**: 4 API instances for traffic, 1–2 workers for jobs.
- Deploying the API doesn't kill running jobs, and the other way round.

Register processors only when `APP_ROLE` is `worker` or `all` (a dynamic module, or `@Processor` classes listed conditionally). Add `"worker": "nest start --entryFile worker"` and `"start:worker:dev"` scripts.

---

## Step 3: The outbox relay

Phase 4 writes rows like `{ type: 'order.paid', payload: { orderNumber }, status: 'pending' }` **in the same transaction** as the change. Now something must deliver them.

```
every few seconds (one scheduler, Step 6):
  claim a batch:   findOneAndUpdate(
                     { status: 'pending', availableAt: { $lte: now } },
                     { $set: { status: 'processing', lockedUntil: now + 60s }, $inc: { attempts: 1 } })
  for each claimed row:
     queue.add(row.type, row.payload, { jobId: `outbox:${row._id}` })   ← BullMQ dedupes by jobId
     mark row 'sent'
  recovery: rows still 'processing' after lockedUntil → back to 'pending' (the relay crashed)
```

Why each piece:
- **Claiming with one atomic update** (the Phase 1 pattern): two relays never take the same row.
- **`jobId = outbox:<id>`**: if the relay crashes after `queue.add` but before marking the row `sent`, it adds the same job again on retry, and BullMQ **ignores** a job whose id already exists. That's idempotency at the queue level.
- **The lease (`lockedUntil`)**: a crashed relay doesn't leave rows stuck forever.

*Why not put jobs in Redis directly from the transaction?* Because Redis and MongoDB can't share a transaction: that's the dual-write problem from Phase 4 again. The outbox **is** the fix; the relay is the second half of it.

*In MySQL:* the relay is `SELECT … FROM outbox WHERE status='pending' ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED`: several relays can work in parallel without blocking each other.

### Tests
- Pay an order (Phase 4 fake webhook) → run the relay → one `send-email` job → the fake sender has the "payment received" email.
- Run the relay twice → still one email.
- Simulate a crash: row stuck in `processing` with an old `lockedUntil` → relay recovers it → sent once.

---

## Step 4: Retries, backoff, permanent errors, dead letters

```ts
queue.add('send-email', data, {
  attempts: 6,
  backoff: { type: 'exponential', delay: 5_000 },   // 5s, 10s, 20s, 40s, 80s
  removeOnComplete: { age: 7 * 24 * 3600 },         // keep a week of history
  removeOnFail: false,                               // never silently drop failures
});
```

- **Exponential backoff:** if the mail server is down, hammering it every second makes things worse. Waiting longer each time gives it room to recover. Add jitter so 10,000 jobs don't all retry at the same second.
- **Transient vs permanent errors:**
  - Timeout, 5xx, "connection refused" → throw a normal error → retried.
  - "Mailbox does not exist", "invalid address", 4xx validation → throw **`UnrecoverableError`** → no retries (retrying can't fix it).
- **Dead letters:** after the last attempt, the job sits in the queue's **failed** set. Listen for the final failure (`@OnWorkerEvent('failed')` with `job.attemptsMade >= job.opts.attempts`) and:
  - record it in a `dead_letters` collection (queue, job name, data, last error, attempts),
  - alert the admins (an email, through… a different queue, or a log alert).
- **Admin endpoints:** `GET /admin/jobs/dead-letters`, `POST /admin/jobs/dead-letters/:id/retry` (re-adds the job, marks the dead letter `retried`).

### Tests
- The fake sender fails twice, then succeeds → the email arrives, `attemptsMade = 3`. (Use a tiny backoff in tests via config.)
- Always failing → a dead letter is recorded after the last attempt.
- `UnrecoverableError` → dead letter after **one** attempt.

---

## Step 5: Idempotent consumers

BullMQ, like webhooks, is **at-least-once**: a worker can send the email, then crash before marking the job done. The job is retried and the email is sent again.

You can't make SMTP transactional, so you make the **effect** idempotent:

```
email_log: { key: 'order.paid:ORD-2026-000123', to, subject, sentAt }   unique index on key
worker:
  1. if email_log has this key → done (already sent)
  2. send
  3. insert email_log { key }     (E11000 → someone else just sent it: fine)
```

There's still a tiny window between 2 and 3 (crash right after sending). It's acceptable for emails (a rare duplicate). It is **not** acceptable for money: that's why Phase 4 passes an **idempotency key to the provider** for refunds, and why you should look for idempotency keys in every external API you use.

*The general rule:* every consumer of a queue, webhook or event must be safe to run twice. Use a natural key: the order number + event type, the outbox id, the provider's event id.

---

## Step 6: Scheduled jobs on many servers

Phase 4's `@Cron('* * * * *')` (deadline release) and `@Cron('*/5 * * * *')` (reconciliation) run in **every** instance. With 3 API servers they run 3 times a minute. They're *safe* (every change has the expected status in its filter), but wasteful, noisy, and racy.

### Option A: BullMQ job schedulers (what we use)
```ts
await queue.upsertJobScheduler('release-expired-payments', { pattern: '* * * * *' });
await queue.upsertJobScheduler('reconcile-payments', { pattern: '*/5 * * * *' });
await queue.upsertJobScheduler('daily-sales-report', { pattern: '0 2 * * *', tz: 'Africa/Cairo' });
```
The schedule is stored **in Redis**, once. Every instance can call `upsertJobScheduler` at startup (it's an upsert, keyed by id), but each tick produces **one** job, which **one** worker takes. Remove `@nestjs/schedule` afterwards.

### Option B: a distributed lock (know it, you'll meet it)
```
SET lock:release-expired <instanceId> NX PX 55000   → only one instance gets "OK"
... do the work ...
release only if the value is still yours (a small Lua script), or let it expire
```
Pitfalls you should be able to explain: the lock expires while the work is still running (choose the TTL carefully, or extend it); a paused process (GC, laptop sleep) wakes up thinking it still holds the lock. That's why a **single scheduler** is usually simpler than locks.

### Test
- Start **two** app instances in one test (two `createTestApp()` with `APP_ROLE=worker`), trigger one scheduler tick → the job is processed **once**.

---

## Step 7: Low-stock alerts

You already store `lowStockThreshold` on variants (default 5). Alert the admin when stock **crosses** it, not on every sale below it:

```
in the checkout transaction (Phase 3), after the conditional $inc:
  if before > threshold && after <= threshold:
     outbox.add('stock.low', { variantId, sku, stock: after }, session,
                `stock.low:${variantId}:${crossingNumber}`)
```
- `before = after + quantity` (you already have `balanceAfter`).
- The **crossing** rule avoids 30 emails for 30 sales of the last items.
- Restocking above the threshold re-arms the alert (store `lowStockAlertedAt`, cleared when stock goes back above).
- The relay (Step 3) delivers it; the worker emails `ADMIN_ALERT_EMAILS`.

---

## Step 8: Password reset

A real feature, and full of security lessons:

```
POST /auth/forgot-password { email }
  → ALWAYS 200 "If this email exists, we sent a link"     ← no user enumeration
  → if the user exists: token = 32 random bytes (base64url)
       store SHA-256(token), userId, expiresAt = now + 30 min, usedAt = null
       outbox/queue: email with https://app/reset?token=<token>
POST /auth/reset-password { token, newPassword }
  → find by SHA-256(token), not used, not expired (atomic: set usedAt in the same update)
  → set the new password (bcrypt), revoke ALL sessions (Phase 1's logout-all)
  → email "your password was changed" (so a real owner notices an attack)
```

Rules and why:
- **Same response whether the email exists or not** (and similar timing: always enqueue a job, the worker decides), so attackers can't discover which emails have accounts.
- **Store a hash** of the token, like refresh tokens in Phase 1: a database leak doesn't give working reset links.
- **Single use, short expiry**, and a new request invalidates older tokens.
- **Rate limit** per email and per IP (a simple Redis counter now; Phase 8 does rate limiting properly).
- **Revoke sessions** after a reset: whoever stole the old password is logged out.

---

## Step 9: Nightly sales report

```
scheduler 'daily-sales-report' at 02:00 Africa/Cairo
  day = yesterday in Cairo time → [from, to) in UTC
  aggregate orders with paidAt (card) or delivered (COD) in [from, to):
     count, revenue (piasters), average order value, top 10 products, by governorate
  upsert daily_reports { date: '2026-12-14' }   (unique on date → re-running is safe)
  email the admins
```

Lessons:
- **Time zones.** Store UTC (you do); compute "yesterday" in the **business** time zone. Cairo is UTC+2 (UTC+3 in summer time): a naive `new Date().setHours(0)` on a UTC server reports the wrong day. Use `Intl`/`date-fns-tz`, and test the boundaries (an order at 23:30 Cairo time belongs to that day, not the next).
- **Idempotent reports:** the unique `date` means a retried job overwrites, never duplicates.
- **Heavy queries on a worker**, never in the API process. (Phase 6 adds indexes and read replicas.)

---

## Step 10: Graceful shutdown and stalled jobs

Deploys send `SIGTERM`. Without care, the process dies mid-job.

- `app.enableShutdownHooks()` in **both** `main.ts` and `worker.ts`, so Nest runs `onModuleDestroy`/`onApplicationShutdown`.
- `@nestjs/bullmq` closes workers on shutdown: `worker.close()` stops taking **new** jobs and **waits** for the active ones to finish. Your platform must give it time (`terminationGracePeriodSeconds` in Kubernetes, `stop_grace_period` in Docker Compose).
- **Stalled jobs:** if a worker dies hard (power loss, `kill -9`), its active job's lock (`lockDuration`, 30 s by default) expires, and BullMQ moves it back to waiting: **another worker retries it**. That's at-least-once again, so Step 5 matters.
- Long jobs: keep `lockDuration` longer than one unit of work, or `job.updateProgress()` / extend the lock; split big jobs into smaller ones.

### Test
- Start a slow job (fake sender that waits 2 s), call `app.close()` → the job completes before close resolves.

---

## Step 11: Queue dashboard and observability

- **Bull Board** (`@bull-board/nestjs` + `@bull-board/express`) at `/admin/queues`, **behind admin auth** (it can retry and delete jobs: never public).
- Log one structured line per job: queue, name, job id, attempt, duration, result. (Phase 9 adds proper logging and metrics.)
- Watch: waiting count (is the worker keeping up?), failed count, oldest waiting job age. A growing backlog is the first sign the worker is down.

---

## Contract for the Flutter app

- `POST /auth/forgot-password { email }` → always `200`. Show: "If an account exists for this email, we've sent a reset link."
- The link opens the app (deep link) or a web page with the token → `POST /auth/reset-password { token, newPassword }`:
  - `200` → "Password changed, please log in" (all devices are logged out).
  - `400 RESET_TOKEN_INVALID` (expired, used, or wrong) → "This link has expired. Request a new one."
- Nothing else changes: checkout is just faster, since emails are no longer in the request.

---

## Common errors and what they mean

| Error | Cause | Fix |
|---|---|---|
| Jobs added but never processed | No worker running (`APP_ROLE=api`), or the processor isn't registered | Start the worker / `APP_ROLE=all` in dev; check the queue name matches |
| `ECONNREFUSED 127.0.0.1:6379` | Redis isn't running | `npm run db:up` |
| Tests interfere with each other or with dev | Same Redis database and key prefix | Tests on database 15 (`/15`), flushed before each file; separate prefix |
| Duplicate emails | Consumer not idempotent; job retried after a crash | `email_log` unique key; `jobId` from the outbox id |
| The same scheduled job runs 3× | `@Cron` in every instance | BullMQ job schedulers (one schedule in Redis) |
| Jobs "stalled", then retried | Worker killed, or a job ran longer than `lockDuration` | Graceful shutdown; longer lock or smaller jobs; idempotent processing |
| Retries hammer a dead provider | Fixed delay, no backoff | Exponential backoff with jitter |
| A bad address retried 6 times | Permanent error treated as transient | `UnrecoverableError` for permanent failures |
| Daily report has the wrong day | Computed in UTC, not Cairo time | Compute the day in `REPORT_TIMEZONE`, test the midnight boundary |
| Jest doesn't exit after tests | Open Redis connections / workers | Close queues, workers and `QueueEvents` in `afterAll` (`app.close()` does it when Nest owns them) |

---

## What actually happened

Things that went differently from the plan above, and why. Read these: they're the real lessons.

1. **Processors are known everywhere, run only in workers.** The plan was to import the processors only when `APP_ROLE` isn't `api`. But Nest builds `AppModule` (and reads validated config) **once per process**, so two apps in one test file couldn't have different roles. Instead, every processor is declared `autorun: false`, and a base class ([`JobProcessor`](../src/jobs/job-processor.ts)) starts its worker only for `worker` / `all`. Tests pick the role by overriding the `APP_ROLE` provider.
2. **BullMQ job ids can't contain `:`.** Our keys look like `order.paid:ORD-2026-000001`, and BullMQ throws `Custom Id cannot contain :` (the colon separates Redis key parts). Hence `toJobId()` (`:` → `_`) and outbox job ids `outbox_<id>`.
3. **No `dead_letters` collection.** BullMQ already keeps jobs that used up their attempts in the queue's **failed set** (`removeOnFail: false`). A copy in MongoDB would be a second source of truth that can disagree (and the "copy it" step can itself fail). So the failed set *is* the dead-letter list: `GET /admin/jobs/failed`, `POST /admin/jobs/:queue/:id/retry`, plus a `DEAD LETTER` log line. Alerting properly is Phase 9. The final failure is detected with `job.finishedOn`: the worker's `failed` event fires on **every** failed attempt.
4. **Every checkout now writes `order.placed`.** COD orders get their "order confirmed" email from it; card orders are confirmed by `order.paid`, so the handler skips them. The Phase 4 test helper `pay.outbox()` now ignores `order.placed`, otherwise every "exactly one outbox row" assertion would have broken.
5. **The reset link never goes into a queue.** If the email job carried the link, it would sit in Redis for days (job history, failed set). So forgot-password queues only `{ email }` on the events queue, and the **worker** looks the user up, creates the token, stores its hash, and sends the email in the same job. A side effect: the API does the same work for known and unknown emails (one `queue.add`), so even the response time reveals nothing. The request isn't written to the outbox because it changes nothing in the database: there's no commit to stay consistent with.
6. **Rate limits need shared state.** A counter in memory gives every API server its own limit. The limits are Redis counters (`INCR` + `EXPIRE NX`): 10 requests per IP per hour (then `429`), 3 emails per address per hour (silently, so the limit doesn't reveal accounts either). Email addresses are hashed in the keys.
7. **Low-stock "re-arming" needs no extra field.** The plan had `lowStockAlertedAt`. Not needed: the crossing test `before > threshold >= after` is only true once per trip below the threshold, and each `$inc` is atomic, so two concurrent checkouts can't both see it.
8. **The time-zone code was tested on the hard day.** Egypt brought summer time back in 2023: on 2026-04-24 the Cairo day has **23 hours**. `zonedDayRange` is built on `Intl` only (no library) and computes the offset twice for that reason.
9. **Graceful shutdown was mostly free.** `@nestjs/bullmq` already closes workers in `onModuleDestroy` (waiting for running jobs) before closing the queues. The missing link was `app.enableShutdownHooks()`, which turns `SIGTERM` into that close. Checked on the built app: dashboard `401` / `200`, then a clean exit on `SIGTERM`.
10. **Bull Board is mounted with Express, not `@bull-board/nestjs`.** That's one dependency less, and it must happen before `app.init()`/`listen()` (Nest adds its 404 handler at init). It's not mounted at all without `QUEUE_DASHBOARD_PASSWORD`, and the password check is constant-time.
11. **Real run.** A built worker process (`node dist/worker`, no HTTP server) took a job from Redis and the email arrived in Mailpit.

Tests: 186 e2e (36 new) and 40 unit, all passing.

## Done checklist

- [x] Redis-backed queues with `@nestjs/bullmq`; tests on Redis database 15, never your `.env`
- [x] `EmailSender` port with SMTP (Mailpit locally) and fake adapters; emails visible at `http://localhost:8025`
- [x] Separate worker entry point (`src/worker.ts`); `APP_ROLE=api|worker|all`
- [x] Outbox relay: atomic claim, lease recovery, `jobId` from the outbox id; Phase 4's `order.paid` / `order.refunded` emails are delivered exactly once in tests
- [x] Retries with exponential backoff; `UnrecoverableError` for permanent failures; dead letters (the failed set) listed and retryable by an admin
- [x] Idempotent email consumer (`email_log` unique key); running a job twice sends one email
- [x] Payment deadline + reconciliation moved from `@Cron` to BullMQ job schedulers; two instances → processed once
- [x] Low-stock alert on the crossing only; re-armed by restocking
- [x] Password reset: no enumeration, hashed single-use 30-minute token, sessions revoked, confirmation email
- [x] Nightly sales report in Cairo time, idempotent per day, midnight boundary tested
- [x] Graceful shutdown: an active job finishes before the process exits
- [x] Bull Board at `/admin/queues`, admin only
- [x] `docs/10-jobs.md` written
- [ ] Flutter contract shared (forgot / reset password, in `docs/10-jobs.md`)
- [ ] PR merged into `master`

## Concepts you should be able to explain after this phase

- Why slow or unreliable work leaves the request (latency, failure isolation, retries)
- Queues, producers, consumers and workers; why the worker is a separate process
- At-least-once delivery and idempotent consumers (and where exactly-once is impossible)
- Exponential backoff with jitter; transient vs permanent errors; dead-letter queues
- The outbox relay: claiming rows atomically, leases, and deduplication by job id
- Why `@Cron` breaks with several servers; single schedulers vs distributed locks (and lock pitfalls)
- Graceful shutdown, `SIGTERM`, and stalled-job recovery
- User enumeration, hashed single-use tokens, and why a reset logs out every device
- Time zones in reports: store UTC, compute business days in local time
