# Backend Learning Roadmap — finishing this e-commerce API

Goal: finish this app **and** run into the problems that real backend teams deal with every day, so you can join an existing project and understand what's going on.

How to use this file:
- Work through the phases in order. Each one builds on the one before.
- Each phase has **Build** (features), **Problems you will hit** (the real lesson), and **Done when** (a checklist).
- Rule: **reproduce the problem before you fix it.** Write a test or script that breaks the app, then fix it, then watch the test pass. This is how you learn it properly.
- Keep one git branch per phase and open a PR into `main`, even when you work alone. This is how teams work.

---

## Where the app is today

You have: Users, Auth (JWT access + refresh), Categories, Attributes, Products with Variants and Inventory Movements, a global response interceptor and exception filter, and MongoDB through Mongoose.

You don't have yet: Cart, Orders, Checkout, Payments, background jobs, caching, file uploads, rate limiting, logging, tests, Docker, CI.

**The existing code already has real bugs.** That's normal, and they make good first lessons (see Phase 1).

---

## Phase 0 — Set up a proper working environment (≈ 1 week)

📄 Step-by-step guide: [phase-0-dev-environment.md](./phase-0-dev-environment.md)

**Build**
- `docker-compose.yml` with **MongoDB as a replica set** (needed for transactions) and **Redis** (needed later).
- Check the env vars at startup (Joi or `class-validator` schema in `ConfigModule.forRoot({ validate })`). The app should refuse to start if `JWT_ACCESS_SECRET` is missing.
- Swagger (`@nestjs/swagger`) at `/docs`.
- A seed script (`npm run seed`) that creates an admin, categories, and about 1,000 products with variants.
- A `.env.example` file, committed (the real `.env` stays ignored).

**Problems you will hit**
| Problem | What you learn |
|---|---|
| "Transaction numbers are only allowed on a replica set member" | MongoDB transactions need a replica set, even on your laptop |
| "Works on my machine" | Docker makes everyone's setup the same |
| App crashes later because of a missing env var | Fail fast: check config at startup |

**Done when**: `docker compose up && npm run seed && npm run start:dev` works on a fresh clone.

---

## Phase 1 — Fix the bugs that are already in the code (≈ 1–2 weeks)

📄 Step-by-step guide: [phase-1-fix-existing-bugs.md](./phase-1-fix-existing-bugs.md)

This is the most important phase. These are the bugs that show up in real production code.

### 1.1 Race condition in inventory (lost update)
In [products.service.ts](../src/products/products.service.ts) `adjustInventory()`:
```ts
const variant = await this.variantModel.findById(variantId);   // read  stock = 5
const balanceAfter = variant.stock + dto.quantity;               // 5 - 3 = 2
variant.stock = balanceAfter;
await variant.save();                                            // write
```
Two requests arrive at the same time. Both read `5`, both write `2`. You sold 6 items but stock dropped by only 3. In checkout this means **overselling**.

- **Reproduce**: a script that fires 20 parallel requests of `-1` on a variant with stock 10. Count how many succeed. More than 10 means the bug is real.
- **Fix**: one atomic, conditional update:
  ```ts
  findOneAndUpdate(
    { _id: variantId, stock: { $gte: qty } },
    { $inc: { stock: -qty } },
    { new: true },
  )
  ```
  If it returns `null`, there wasn't enough stock.
- **Concepts**: read-modify-write, atomic operations, check-then-act, optimistic concurrency (`__v` / `optimisticConcurrency: true`).

### 1.2 Partial writes (no transactions)
- `adjustInventory()` updates stock, then creates the movement. If the second write fails, stock changed but there's no history.
- `create()` creates the product, then the variants one at a time. If variant #3 fails (duplicate SKU), you're left with a half-built product.
- `remove()` runs `deleteMany` on variants, then deletes the product.
- **Fix**: `connection.startSession()` + `session.withTransaction(...)`, and pass `{ session }` to every query inside it.
- **Concepts**: ACID, atomicity, transaction retries (`TransientTransactionError`), keeping transactions short.

### 1.3 Money is not guaranteed to be an integer
The DTOs already require integer prices in the smallest unit (`@IsInt()`, "price in cents"), which is the right design: `price: 15050` = 150.50 EGP, because `0.1 + 0.2 = 0.30000000000000004`. But the **schema** doesn't enforce it, and the Phase 0 seed inserted decimal prices through `insertMany` (which skips DTOs).
- **Fix**: an integer validator in the schema (`Number.isInteger`), a seed that uses piasters, a query that finds existing bad data, and `percentage ≤ 100`.
- **Concepts**: validate at the database layer too, not only the API; why you can't migrate data whose unit was never recorded (full migrations in Phase 9).

### 1.4 Refresh token: one per user
`issueTokens()` saves a single `refreshTokenHash` on the user. Log in on a phone, then on the dashboard → the phone gets logged out. There's also no logout endpoint, and a stolen refresh token stays valid for 30 days.
- **Fix**: a `sessions` collection (one row per device: `userId`, `tokenHash`, `userAgent`, `expiresAt`, `revokedAt`). Use **refresh token rotation with reuse detection**: if an old token gets used again, revoke the whole session family.
- **Concepts**: sessions vs stateless JWT, token revocation, TTL indexes for automatic cleanup.

### 1.5 CORS is wide open
`origin: true, credentials: true` allows **every** site to make requests with credentials. Use an allowlist from env.

### 1.6 Anyone can register as admin (mass assignment)
`CreateUserDto` has an optional `role` field, and `POST /auth/register` uses it. So a request with `"role": "admin"` creates an admin account.
- **Fix**: a separate `RegisterDto` without `role` (register always creates `user`). Only admins can set roles, through the admin users endpoint.
- **Concepts**: mass assignment, why public DTOs and admin DTOs are different classes.

**Done when**: each bug has a test that failed before the fix and passes after it.

---

## Phase 2 — Cart (≈ 1 week)

📄 Step-by-step guide: [phase-2-cart.md](./phase-2-cart.md)

**Build**: add/update/remove items, get the cart, guest cart (by `cartId` cookie/header), merge the guest cart into the user cart on login.

**Problems you will hit**
| Problem | Solution |
|---|---|
| Price changed after the item was added to the cart | Store `priceAtAdd`, but always **recalculate from the DB** at checkout and tell the user what changed |
| Variant archived/deleted while it sits in a cart | Validate on read and mark items as `unavailable` |
| User sends `price` in the request body | **Never trust client prices.** Accept only `variantId` + `quantity` |
| Two tabs add the same item at once → duplicate line | Unique index or atomic `$inc` on the existing line |
| Old abandoned guest carts pile up | TTL index (`expireAfterSeconds`) |
| Guest cart + user cart both have item X on login | Write down a merge rule (sum, capped at stock) |

**Concepts**: embedding vs referencing in Mongo (cart items as an embedded array), TTL indexes, validating against the source of truth.

---

## Phase 3 — Orders & Checkout (≈ 2–3 weeks) ⭐ the core of backend work

📄 Step-by-step guide: [phase-3-orders-checkout.md](./phase-3-orders-checkout.md)

**Build**: addresses, `POST /checkout` → creates an order, order history, admin order management, cancel/return.

**Problems you will hit**
1. **Double-click / retry creates two orders.** The mobile app times out and retries.
   → **Idempotency key**: the client sends `Idempotency-Key: <uuid>`. Store it with a unique index and return the first result on retries. *Every payment API in the world works this way.*
2. **Overselling at checkout.** Several variants have to be decremented together, and if one fails, all of them have to roll back.
   → A transaction around: check stock → decrement each variant (conditional `$inc`) → create the order → write inventory movements → clear the cart.
3. **The order must not change when the product changes.** The product gets renamed or repriced next month.
   → **Snapshot** name, SKU, price, discount, and image into the order items. Orders are history and must not change.
4. **Order status chaos.** Someone sets `delivered` on a `cancelled` order.
   → A **state machine**: `pending → paid → processing → shipped → delivered`, with `cancelled`/`refunded` only from allowed states. Reject invalid transitions. Keep a status history.
5. **Readable order numbers** (`ORD-2026-000123`), not ObjectIds → an atomic counter collection (`findOneAndUpdate` + `$inc` + `upsert`).
6. **Cancel must return stock** → in the same transaction, with an inventory movement (`refType: 'order'`, `refId`). Your movement schema already supports this.
7. **IDOR**: user A calls `GET /orders/<B's id>` → always filter by `userId` for non-admins. This is one of the most common security bugs in real APIs.

**Done when**: 50 parallel checkouts on a product with stock 10 → exactly 10 orders, stock 0, 10 movements, and no duplicates when the same idempotency key is sent twice.

---

## Phase 4 — Payments (≈ 2 weeks)

📄 Step-by-step guide: [phase-4-payments.md](./phase-4-payments.md)

**Build**: integrate a real gateway in sandbox mode (Paymob is common in Egypt, Stripe elsewhere), plus Cash on Delivery.

**Problems you will hit**
| Problem | Solution |
|---|---|
| The user closes the browser after paying, so your redirect never runs | **Webhooks** are the source of truth, not the redirect |
| Fake webhook calls ("order paid!") | Verify the **HMAC signature** on every webhook |
| The gateway sends the same webhook 3 times | Idempotent handler: store the processed `eventId` (unique index) |
| Webhooks arrive out of order | Check the state machine and ignore old events |
| Payment succeeded but your DB write failed | Retries, a reconciliation job that asks the gateway for status |
| Stock reserved but the user never pays | Reservation with `expiresAt` + a job that releases it (Phase 5) |
| "Order paid" + "send email" must both happen | **Transactional Outbox pattern**: write an event row in the same transaction, then a worker publishes it |

**Concepts**: webhooks, at-least-once delivery, idempotency, eventual consistency, the outbox pattern, and never storing card data (PCI).

---

## Phase 5 — Background jobs & queues (≈ 1–2 weeks)

📄 Step-by-step guide: [phase-5-background-jobs.md](./phase-5-background-jobs.md)

**Build**: BullMQ + Redis (`@nestjs/bullmq`). Jobs: send emails (order confirmation, password reset), release expired stock reservations, low-stock alerts (you already have `lowStockThreshold`), a nightly sales report.

**Problems you will hit**
- A slow email provider makes `POST /checkout` take 4 seconds → move it out of the request into a queue.
- The job fails → retries with **exponential backoff**, then a **dead-letter** queue.
- The job runs twice → **jobs must be idempotent** (same idea as webhooks).
- A cron job runs on 3 servers at once → a distributed lock (Redis) or a single scheduler.
- The app shuts down mid-job → **graceful shutdown** (`app.enableShutdownHooks()`).

---

## Phase 6 — Performance: queries, indexes, caching (≈ 2 weeks)

📄 Step-by-step guide: [phase-6-performance.md](./phase-6-performance.md)

Seed **100k products / 300k variants** first. Performance problems only show up with real amounts of data.

**Problems you will hit**
| Problem | Solution |
|---|---|
| Product list takes 2s | `.explain('executionStats')`, look for `COLLSCAN`, design indexes using the **ESR rule** (Equality, Sort, Range) |
| `page=5000` is slow (`skip` reads and throws away 50k docs) | **Cursor/keyset pagination** (`?after=<lastId>`) |
| `populate` in a loop → 1 + N queries | Batch with `$in`, or `$lookup` in an aggregation pipeline |
| Filtering by price/attributes across variants | Aggregation pipelines, or denormalize `minPrice`/`maxPrice` onto the product |
| Text search | Mongo text index or Atlas Search; know when you'd need Elasticsearch/Meilisearch |
| Same category tree loaded 1,000×/min | **Redis cache** + **cache invalidation** on update (the hard part). Cache-aside pattern, TTLs |
| Too many indexes slow down writes | Every index has a write cost, so keep only the ones you need |

Also review the existing `ProductVariantSchema.index({ product, price, stock, isActive })`. Is it actually used by any query? Prove it with `explain`.

**Tools**: k6 or autocannon for load testing. Measure p95 latency before and after each change.

---

## Phase 7 — Files & images (≈ 1 week)

**Build**: product image uploads.
- Uploading through your server blocks it and fills the disk → **pre-signed URLs** to S3 / Cloudflare R2 / MinIO (in docker-compose). The client uploads directly.
- Validate type and size, and generate thumbnails in a background job.
- Orphaned files after a product is deleted → a cleanup job.

---

## Phase 8 — Security hardening (≈ 1–2 weeks)

| Item | Why |
|---|---|
| Rate limiting (`@nestjs/throttler` + Redis store) on `/auth/login`, `/auth/register`, password reset | Brute force, credential stuffing |
| `helmet` | Security headers |
| Email verification + password reset (one-time hashed tokens with expiry) | Account takeover |
| Ownership checks everywhere (orders, addresses, cart) | IDOR (Phase 3) |
| Mongo injection: `{ "email": { "$ne": null } }` in the body | Your `ValidationPipe whitelist` helps; understand **why** |
| Mass assignment: user sends `role: "admin"` on update | DTO whitelisting. Check `UpdateUserDto` |
| Audit log for admin actions (who changed the price, when) | Teams need this to debug "who did this?" |
| Secrets management, rotating the JWT secret | Never commit `.env` |
| Read the **OWASP API Security Top 10** | It's the shared vocabulary of every security review |

---

## Phase 9 — Features that teach data-modeling trade-offs (≈ 2 weeks)

- **Coupons**: `maxUses = 100`, 500 people use it at the same moment → the same race as inventory, solved with a conditional `$inc`. Per-user limits use a unique compound index.
- **Reviews & ratings**: only buyers can review (check against orders). Store `avgRating`/`reviewCount` on the product (denormalization) and keep it in sync. Learn **why** you'd denormalize and how the copy goes stale.
- **Wishlist**: simple, but practice unique compound indexes `{ user, variant }`.
- **Soft delete** vs hard delete: you already archive products. Make it consistent (`deletedAt`) and handle unique indexes on soft-deleted rows (partial indexes).
- **Schema migrations**: use `migrate-mongo` to move money to integers (Phase 1.3) and rename fields **without downtime**: expand → migrate data → contract.

---

## Phase 10 — Testing (do it all along, review it here)

- **Unit tests**: pricing/discount math, the order state machine, coupon rules (pure functions, so they're easy to test).
- **Integration tests**: services against a real Mongo (`mongodb-memory-server` in replica-set mode, or Testcontainers).
- **E2E tests**: `supertest` on the full flow: register → login → add to cart → checkout → webhook → order paid.
- **Concurrency tests**: the parallel checkout test from Phase 3, kept forever.
- Know what to mock (external APIs: payment, email) and what not to mock (your own DB).

---

## Phase 11 — Production readiness (≈ 2 weeks)

| Topic | What to do |
|---|---|
| Structured logging | `nestjs-pino`, JSON logs, **request ID / correlation ID** on every log line |
| Health checks | `@nestjs/terminus`: `/health` checks Mongo + Redis |
| Errors | Sentry. Never leak stack traces to clients in prod (check your `AllExceptionsFilter`) |
| Dockerfile | Multi-stage build, non-root user, small image |
| CI | GitHub Actions: lint → test → build on every PR |
| API versioning | `/v1/...` so the Flutter app doesn't break when you change things |
| Deploy | Railway/Render/Fly.io/VPS + MongoDB Atlas. Learn env-per-stage: dev, staging, prod |
| Graceful shutdown | Finish in-flight requests and jobs before exit |
| Horizontal scaling | Run 2 instances: in-memory state breaks (cache, rate limits, cron), so move it to Redis |

---

## Frontend — dashboard and website (React + TypeScript)

📄 Guide for part 1, the admin dashboard: [frontend-1-dashboard.md](./frontend-1-dashboard.md). Done before Phase 12, which is paused. The code lives in its own repository.

📄 Guide for part 2, the website: [frontend-2-website.md](./frontend-2-website.md).

---

## Phase 12 — Learn SQL / PostgreSQL (≈ 3–4 weeks, important for jobs)

Most backend teams you will join use **PostgreSQL**. After finishing the app in Mongo, rebuild the **Orders + Inventory** part in PostgreSQL with Prisma or TypeORM (a small separate branch or project).

You will learn:
- Normalization, foreign keys, joins, `CHECK (stock >= 0)` constraints that the DB enforces for you
- `SELECT ... FOR UPDATE` (pessimistic locking) vs `UPDATE ... SET stock = stock - 1 WHERE stock >= 1`
- **Isolation levels** (Read Committed, Repeatable Read, Serializable) and **deadlocks** (always lock rows in the same order!)
- Migrations as a normal daily workflow
- `EXPLAIN ANALYZE`, B-tree indexes, N+1 in ORMs
- Connection pooling (and why 50 app instances × 20 connections kills the DB)

Then you can answer the classic interview/team question: *"When would you pick Mongo vs Postgres?"*

---

## Working in a team: skills to practice the whole time

- **Git**: feature branches, small PRs, rebase vs merge, resolving conflicts, Conventional Commits (`feat:`, `fix:`).
- **Code review**: review your own PR the next day as if someone else wrote it.
- **Reading unfamiliar code**: pick an open-source NestJS project (e.g. on GitHub) and trace one request from controller → service → DB. This is what your first week at a new job looks like.
- **Docs**: you already have `docs/`, which is great. Add short **ADRs** (Architecture Decision Records): "We store money as integers because…".
- **Debugging**: use the VS Code debugger (`npm run start:debug`) instead of `console.log`, and read Mongo slow-query logs.
- **Estimating & splitting work** into tickets small enough for one PR.

---

## Problems cheat sheet (the ones that come up most on real teams)

| # | Problem | Where you'll meet it | Key solution |
|---|---|---|---|
| 1 | Race condition / lost update | Inventory, coupons, counters | Atomic conditional updates, locking |
| 2 | Partial failure | Checkout, product create | Transactions |
| 3 | Duplicate requests | Checkout, payments, webhooks | Idempotency keys + unique indexes |
| 4 | Distributed side effects | Order paid → email/stock/analytics | Outbox pattern, queues |
| 5 | Slow queries | Product listing, search | Indexes, explain, keyset pagination |
| 6 | Stale cache | Categories, product pages | Cache invalidation strategy, TTL |
| 7 | N+1 queries | Populates, ORMs | Batching, `$lookup`/joins |
| 8 | Floating-point money | Prices, totals | Integer minor units |
| 9 | Broken access control (IDOR) | Orders, addresses | Ownership checks |
| 10 | Changing a schema with live data | Every real project | Migrations, expand/contract |
| 11 | Retried jobs running twice | Queues, cron | Idempotent jobs, locks |
| 12 | Breaking mobile clients | API changes | Versioning, backward compatibility |
| 13 | "What happened in prod?" | Everywhere | Structured logs, correlation IDs, Sentry |
| 14 | State in memory breaks when scaled | Rate limit, cache, cron | Move shared state to Redis |

---

## Suggested timeline (part-time, ~10–15 h/week)

| Months | Phases |
|---|---|
| 1 | 0, 1, 2 |
| 2 | 3 |
| 3 | 4, 5 |
| 4 | 6, 7, 8 |
| 5 | 9, 10, 11 |
| 6 | 12 + polishing, deploy, write a README that explains your design decisions |

When you finish, you'll have a deployed API with tests and CI, and you'll be able to explain **why** each design decision was made. That's what backend teams look for.
