# Nest e-commerce — docs index

**Instruction for AI agents:** Read every file in this `docs/` folder before exploring or changing code. Prefer these docs over grepping the whole repo unless you need exact current line content.

## Stack

- NestJS 11 + Mongoose 9 + MongoDB
- JWT auth (`@nestjs/jwt`, Passport JWT)
- bcrypt for passwords and refresh-token hashes
- `class-validator` / `class-transformer` with global `ValidationPipe`
- Port: `3001` (see `.env` `PORT`)
- Base URL for local clients: `http://localhost:3001`
- CORS enabled for Flutter web

## Feature docs

| File | Topic |
|------|--------|
| [00-overview.md](./00-overview.md) | App bootstrap, modules, env, response envelope |
| [01-users.md](./01-users.md) | User schema, CRUD, password hashing, admin-only routes |
| [02-auth.md](./02-auth.md) | Register, login, refresh, JWT payload, guards/roles |
| [03-categories.md](./03-categories.md) | Categories/subcategories via `parent`, tree API |
| [04-common.md](./04-common.md) | Response interceptor, exception filter, ValidationPipe |
| [05-products.md](./05-products.md) | Products, variants, discounts, inventory ledger, filters |
| [06-attributes.md](./06-attributes.md) | Site-wide attribute definitions (Color, Size, …) |
| [07-cart.md](./07-cart.md) | Storefront (public catalog), cart, guest token, merge, notices, Flutter contract |
| [08-orders.md](./08-orders.md) | Addresses, checkout (transaction, idempotency, error codes), order state machine, cancel, admin orders, Flutter contract |
| [09-payments.md](./09-payments.md) | Card payments: provider port/adapters, payment attempts, webhooks, event processing, deadline + late payments, reconciliation, outbox, refunds, Flutter contract |
| [10-jobs.md](./10-jobs.md) | Background jobs: queues, worker process, outbox relay, retries and dead letters, schedules, emails (Mailpit), low-stock alerts, password reset, daily report, queue dashboard, Flutter contract |
| [11-performance.md](./11-performance.md) | Performance: product indexes (and the query each serves), cursor paging, price/stock copies, search + suggestions (Arabic), Redis cache + invalidation, speed goals, load test and explain scripts, Flutter contract |
| [12-files.md](./12-files.md) | Files and images: object storage port (MinIO/S3/R2), pre-signed uploads, the image job (sharp, WebP sizes, EXIF removal), `imageIds` on products/variants/categories, public `images/`, orphan cleanup, error codes, Flutter contract |
| [13-security.md](./13-security.md) | Security: headers, rate limits table, passwords, email verification, taking access back, JWT keys and rotation, `$` operator refusal, route classification, audit log, checkout limits, production secrets, error codes, Flutter contract |
| [14-data-modeling.md](./14-data-modeling.md) | Data modeling: migration runner, coupons (last uses, once per customer, order snapshot), reviews with a copied rating, wishlist, deleting users and categories, expand → migrate → contract, error codes, Flutter contract |
| [15-testing.md](./15-testing.md) | Testing: the commands, coverage and mutation floors, which kind of test to write, what we fake, one database per worker, how to write an e2e test, the helpers in `test/utils` |
| [16-production.md](./16-production.md) | Production: JSON logs and `requestId`, `/health/live` and `/health/ready`, Sentry, `/v1` versions, graceful shutdown, several copies, the Docker image, CI, stages (`APP_ENV`), deploy and rollback runbook |
| [17-staging-free.md](./17-staging-free.md) | Staging for $0: Render + MongoDB Atlas + Redis Cloud + Cloudflare R2 + Brevo, click by click; what free costs (sleep, one process, port 2525); seeding once; checks |

## Learning roadmap

| File | Topic |
|------|--------|
| [ROADMAP.md](./ROADMAP.md) | Full backend learning plan (Phases 0–12) |
| [phase-0-dev-environment.md](./phase-0-dev-environment.md) | Phase 0: Docker (Mongo replica set + Redis), env validation, Swagger, seed |
| [phase-1-fix-existing-bugs.md](./phase-1-fix-existing-bugs.md) | Phase 1: register-as-admin, CORS, inventory race, transactions, money as integers, sessions |
| [phase-2-cart.md](./phase-2-cart.md) | Phase 2: storefront reads, cart (guest token, atomic updates, recompute, merge, TTL) |
| [18-children.md](./18-children.md) | Children, their sizes, and "which size?" |
| [19-ads.md](./19-ads.md) | Before paid ads: a new database, backups, news of an order, only cash |
| [phase-3-orders-checkout.md](./phase-3-orders-checkout.md) | Phase 3: addresses, order snapshots, order numbers, checkout transaction, idempotency keys, state machine, cancel, IDOR |
| [phase-4-payments.md](./phase-4-payments.md) | Phase 4: provider abstraction, card checkout + reservation, signed webhooks, idempotent event processing, deadlines and late payments, reconciliation, outbox, refunds |
| [phase-5-background-jobs.md](./phase-5-background-jobs.md) | Phase 5: BullMQ queues, worker process, outbox relay, retries/backoff/dead letters, idempotent consumers, schedulers on many servers, low-stock alerts, password reset, nightly report, graceful shutdown |
| [phase-6-performance.md](./phase-6-performance.md) | Phase 6: big seed and load testing, explain plans, ESR indexes, keyset pagination, denormalized price/stock, search (incl. Arabic), N+1 hunting, Redis cache + invalidation, index write cost |
| [phase-7-files-images.md](./phase-7-files-images.md) | Phase 7: object storage (MinIO/S3/R2), pre-signed uploads, checking real file content, WebP sizes in a background job, EXIF removal, immutable public images, orphan cleanup |
| [phase-8-security.md](./phase-8-security.md) | Phase 8: helmet, trusted proxy IP, Redis rate limits (login per IP + email), timing-safe login, password rules, email verification, revoking access tokens, NoSQL injection and mass assignment tests, route/ownership checks, audit log, JWT key rotation, OWASP API Top 10 |
| [phase-9-data-modeling.md](./phase-9-data-modeling.md) | Phase 9: migration runner, coupons (race on the last use, once per customer), reviews with a copied rating and nightly repair, wishlist without N+1, soft delete and anonymized users, expand → migrate → contract |
| [phase-10-testing.md](./phase-10-testing.md) | Phase 10: fix the test scripts and measure coverage, fill the gaps (money rules, attributes), a sign-up-to-review smoke test, no real-time waits and no flaky tests, parallel e2e, contract tests for fakes, mutation testing |
| [phase-11-production.md](./phase-11-production.md) | Phase 11: JSON logs with the request id, health checks, errors (no stack to clients, Sentry), API versioning, graceful shutdown, two copies at once, Dockerfile, CI, environments and the first deploy |
| [frontend-1-dashboard.md](./frontend-1-dashboard.md) | Frontend 1: plan for the admin dashboard (React, TypeScript, Vite) in its own repository: what the backend still needs, decisions, steps |
| [frontend-2-website.md](./frontend-2-website.md) | Frontend 2: plan for the customer website (Next.js): what the backend still needs, decisions, steps |
| [design/DESIGN.md](./design/DESIGN.md) | The look of both sites: colors, fonts, shapes, wording |
| [design/stitch-prompts.md](./design/stitch-prompts.md) | A ready Google Stitch prompt for each screen, and how to check the result |
| [design/screens/](./design/screens/README.md) | The approved drawings of all 11 screens, and what to fix while building them |

## Related frontend

Flutter admin dashboard lives in a separate repo:

`/Users/macber/projects/free/e_commerce`

See that project’s `docs/` folder for UI/DI/router details.
