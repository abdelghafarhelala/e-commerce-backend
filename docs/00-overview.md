# Overview — Nest bootstrap and architecture

## Purpose

Backend API for an e-commerce system. Admin dashboard (Flutter) and a future shopper app consume these endpoints.

## Entry and config

- [`src/main.ts`](../src/main.ts): creates the Nest app, calls `configureApp()` from [`src/app.setup.ts`](../src/app.setup.ts) (CORS allowlist from `CORS_ORIGINS` + global `ValidationPipe` with `whitelist: true`, `transform: true`, `exposeDefaultValues: true`; e2e tests call the same function), sets up Swagger at `/docs` when `NODE_ENV !== production`, listens on `PORT` read from `ConfigService` (default `3001`).
- [`src/app.module.ts`](../src/app.module.ts): loads `ConfigModule` globally, validates env with Joi, connects Mongo via `MongooseModule.forRootAsync` reading `MONGO_URI`, imports `UsersModule`, `AuthModule`, `CategoriesModule`, `ProductsModule`, `AttributesModule`, registers global `ResponseInterceptor` and `AllExceptionsFilter`.

## Environment (`.env`)

All keys are validated at startup by Joi ([`src/config/env.validation.ts`](../src/config/env.validation.ts)), and the app refuses to start if any are invalid. Template: [`.env.example`](../.env.example).

| Key | Role |
|-----|------|
| `NODE_ENV` | `development` \| `test` \| `production` (default `development`). Swagger is off in production, and the seed refuses to run there (and on any database with orders, or data it didn't make) |
| `MONGO_URI` | Mongo connection string. Docker: `mongodb://localhost:27018/ecommerce?replicaSet=rs0` (replica set, so transactions work) |
| `REDIS_URL` | Redis (Docker: `redis://localhost:6379`): queues, schedules, rate limits. Tests use database `/15` |
| `PORT` | HTTP port (default `3001`) |
| `TRUST_PROXY` | Proxies in front of the app (default `0`: `X-Forwarded-For` ignored). Behind one load balancer: `1`. See [13-security.md](./13-security.md) |
| `EMAIL_VERIFY_URL` | Page that receives `?token=` from the "Confirm your email" email (default `http://localhost:3000/verify-email`) |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` / `SEED_PRODUCTS` | Used by `npm run seed`; the first two also by `npm run shop:prepare` |
| `JWT_ACCESS_SECRET` | Signs/verifies access tokens (HS256 only, `kid` in each token). Production refuses the `.env.example` value (anything with `change-me`) |
| `JWT_ACCESS_SECRET_PREVIOUS` | Optional. During a key rotation: the OLD secret, still accepted for 15 minutes. See [13-security.md](./13-security.md) |
| `JWT_ACCESS_EXPIRES` | Access token lifetime: `30s`, `15m`, `1h`... Default `15m`, at most `1h` (Phase 8): the app refuses to start with more |
| `REFRESH_TOKEN_TTL_DAYS` | Session / refresh token lifetime in days (default `30`). Refresh tokens are opaque strings in the `sessions` collection, not JWTs |
| `SHIPPING_FEE` / `FREE_SHIPPING_THRESHOLD` | Checkout shipping in piasters (defaults `5000` = 50 EGP, free from `100000` = 1,000 EGP) |
| `CARD_PAYMENTS` | `true`: cards and wallets too (Fawry with XPay). Default `false`: only cash on delivery, here and on the website. See [19-ads.md](./19-ads.md) |
| `PAYMENT_PROVIDER` | `fake` (default: in-memory, no account; tests/CI) \| `paymob` \| `xpay`. Production must be `paymob` or `xpay` (the fake webhook secret is public) |
| `PAYMENT_DEADLINE_MINUTES` / `PAYMENT_RECONCILE_AFTER_MINUTES` | Unpaid card orders release stock after this (default `15`; with `xpay` default `31` and minimum `31`, because XPay pages live at least 30 minutes and must close first); open payments older than this are checked with the provider (default `10`) |
| `APP_PUBLIC_URL` | Public URL of this API (the tunnel in dev); builds webhook and return URLs |
| `PAYMOB_SECRET_KEY` / `PAYMOB_PUBLIC_KEY` / `PAYMOB_API_KEY` / `PAYMOB_HMAC_SECRET` / `PAYMOB_CARD_INTEGRATION_ID` | Required **only** when `PAYMENT_PROVIDER=paymob`. Test-mode keys only on a laptop; staging refuses `_live_` keys, production `_test_` ones. `PAYMOB_WALLET_INTEGRATION_ID` is optional: empty = cards only. `PAYMOB_BASE_URL` defaults to `https://accept.paymob.com` |
| `FAKE_PAYMENT_WEBHOOK_SECRET` | Signs the fake provider's webhooks (default `fake-webhook-secret`) |
| `JOBS_ENABLED` | Registers the schedules in Redis at startup (outbox relay, payment deadline, reconciliation, daily report). `false` in tests, which add jobs or call the services directly |
| `APP_ROLE` | `all` (default: HTTP + jobs), `api` (HTTP only), `worker` (jobs only, `npm run start:worker`) |
| `QUEUE_PREFIX` / `JOB_BACKOFF_MS` | Redis key prefix of the queues (default `shop`); first retry delay, doubling (default `5000`) |
| `EMAIL_TRANSPORT` / `SMTP_URL` / `EMAIL_FROM` | `smtp` (default, Mailpit at `smtp://localhost:1025`) \| `brevo` (Brevo's web API over HTTPS, for hosts that block SMTP) \| `fake` (in memory, tests); sender address |
| `BREVO_API_KEY` | Required **only** when `EMAIL_TRANSPORT=brevo`: an API key (`xkeysib-…`), not the SMTP key |
| `ADMIN_ALERT_EMAILS` | Comma-separated recipients of new orders, low-stock alerts and daily reports; empty = every admin user |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Telegram messages for the staff: new orders, returns, refunds to send ([how](19-ads.md)). Both or none; empty = off |
| `DASHBOARD_URL` | The dashboard's address, for the link in the "New order" email. Empty: no link |
| `PASSWORD_RESET_URL` | Page or deep link that receives `?token=…` (default `http://localhost:3000/reset-password`) |
| `REPORT_TIMEZONE` | Business time zone of the daily report (default `Africa/Cairo`; must be a valid IANA zone) |
| `QUEUE_DASHBOARD_PASSWORD` | 16+ characters: enables Bull Board at `/admin/queues` (user `admin`). Unset: no dashboard |
| `STORAGE_ENDPOINT` / `STORAGE_REGION` / `STORAGE_BUCKET` | Object storage (S3 API). Defaults = local MinIO: `http://localhost:9000`, `us-east-1`, bucket `ecommerce`. Tests force `ecommerce-test`. See [12-files.md](./12-files.md) |
| `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` | Storage keys (default `minioadmin`; **required** in production, and never `minioadmin` there) |
| `STORAGE_PUBLIC_URL` | Base of public image URLs (default `http://localhost:9000/ecommerce`; a CDN later) |
| `UPLOAD_MAX_BYTES` | Largest upload (default 10 MB) |
| `CORS_ORIGINS` | Comma-separated browser origins allowed with credentials. Outside production any `http://localhost:<port>` is also allowed |

## Local infrastructure and tooling

- **Tests:** `npm run test:e2e` runs e2e tests ([`test/`](../test)) against the Docker Mongo, up to 4 files at once, each worker with its own database `ecommerce_w<n>_test` and Redis prefix `test<n>` (set in `test/setup-env.ts`; the helper refuses any db not ending in `_test`), and the Docker MinIO, bucket `ecommerce-test` (same rule: it must end in `-test`). Jest runs with `--experimental-vm-modules` because `@nestjs/*` v12 packages are ESM-only, and with a 4 GB heap (`--max-old-space-size=4096`): each test file loads the app again in one process, and past ~50 files Node's default 2 GB isn't enough. All test commands, coverage floor and mutation testing: [15-testing.md](./15-testing.md).
- **Schemas:** reference fields must use `MongooseSchema.Types.ObjectId` (`import { Schema as MongooseSchema } from 'mongoose'`). `Types.ObjectId` silently becomes `Mixed` with `@nestjs/mongoose` v12. Money fields use the `integerMinorUnits` validator ([`src/common/validators/money.ts`](../src/common/validators/money.ts)).
- **Raw body:** the app is created with `{ rawBody: true }` in `main.ts` **and** in `test/utils/test-app.ts` (webhook signatures are checked over the exact bytes).
- **Migrations:** [`src/database/migrations/`](../src/database/migrations), run via npm scripts (e.g. `npm run migrate:string-refs`).
- **Performance:** `SEED_PRODUCTS=100000 npm run seed` for a big catalog (dev database only), then `npm run bench` (load test on the **built** app) and `npm run bench:explain` (query plans). Plan, query-count and index-list tests guard the main queries. See [11-performance.md](./11-performance.md).

- [`docker-compose.yml`](../docker-compose.yml): `mongo` (8.0, single-member replica set `rs0`, port **27018**), `redis` (7, port 6379), `mailpit` (fake SMTP on 1025, inbox at http://localhost:8025), and `minio` (object storage: S3 API on 9000, console on http://localhost:9001, `minioadmin`/`minioadmin`; buckets `ecommerce` and `ecommerce-test` and their rules are set by [`docker/minio/start.sh`](../docker/minio/start.sh)).
- Swagger UI at `/docs` (set up in `main.ts`; the `@nestjs/swagger` CLI plugin in `nest-cli.json` reads DTOs + class-validator decorators automatically). Controllers carry `@ApiTags`, and guarded ones carry `@ApiBearerAuth`.
- [`src/database/seed.ts`](../src/database/seed.ts): deterministic (`faker.seed(42)`), idempotent dev seed. Uses `create()` for users (so the password hook runs) and batched `insertMany` for products, variants, and movements. Since Phase 7 it also makes 20 sample pictures through the real image pipeline and writes them to the bucket ([`seed-images.ts`](../src/database/seed-images.ts)).

## Module map

```
AppModule
├── ConfigModule (global)
├── MongooseModule.forRootAsync
├── QueuesModule (global: Redis, queues emails/events/maintenance/images, rate limiter; see 13-security.md)
├── ThrottlerModule (every route rate limited, counters in Redis; APP_GUARD AppThrottlerGuard)
├── FilesModule  (global: FileStorage port → S3 adapter for MinIO / S3 / R2; see 12-files.md)
├── CacheModule  (global: cache-aside in Redis, own fail-fast connection; see 11-performance.md)
├── AuditModule  (global: append-only audit log of admin changes, GET /admin/audit; see 13-security.md)
├── EmailsModule      (EmailSender port, templates, email queue + log)
├── JobsModule        (events + maintenance processors, schedules, admin jobs)
├── ReportsModule     (daily sales report)
├── UsersModule
├── AuthModule  (imports UsersModule via forwardRef)
├── CategoriesModule
├── ProductsModule
├── AttributesModule
├── StorefrontModule  (public /store reads; uses ProductsService + CategoriesService)
├── CartModule        (guest + user carts; exports CartService)
├── AddressesModule   (address book; exports AddressesService)
├── PaymentsModule    (provider port + fake/Paymob/XPay adapters, payments + webhook_events; exports PaymentAttemptsService)
├── OutboxModule      (transactional outbox rows + relay to the events queue)
├── UploadsModule     (admin uploads, image job, attaching images, nightly cleanup;
│                      used by Products, Categories and Jobs)
├── OrdersModule      (checkout, orders, admin orders, webhooks, payment jobs, refunds;
│                      uses CartService, AddressesService, PaymentsModule, OutboxModule)
├── CouponsModule     (coupons, redemptions, preview; used by checkout and cancel; see 14-data-modeling.md)
├── ReviewsModule     (buyers' reviews, copied rating, nightly repair-ratings)
└── WishlistModule    (per-product wishlist)
```

## Request / response conventions

### Success body (all routes)

Produced by [`ResponseInterceptor`](../src/common/interceptors/response.interceptor.ts):

```json
{
  "statusCode": 200,
  "message": "success or custom @ResponseMessage",
  "data": {}
}
```

Paginated lists also include `page`, `hasData`, `totalPages` when the service returns `{ data, page, totalPages }`. Cursor lists (the storefront product list) include `nextCursor` and `hasMore` instead.

Default HTTP status: `201` for `POST` unless `@HttpCode` overrides (login uses `200`). `statusCode` in the JSON body matches the HTTP status.

### Error body

Produced by [`AllExceptionsFilter`](../src/common/filters/all-exceptions.filter.ts):

```json
{
  "statusCode": 401,
  "message": "single string (arrays joined)",
  "data": null
}
```

### Auth header

Protected routes expect:

```http
Authorization: Bearer <accessToken>
```

Bodies must be JSON (`Content-Type: application/json`), not form-data.

## Important patterns already used

- Schema `timestamps: true` → `createdAt` / `updatedAt`
- Mongo `_id` exposed as `id` via `toJSON: { virtuals: true }`
- Duplicate unique keys (email/slug) mapped from Mongo `11000` → `ConflictException`
- Roles: `admin` | `user` (`src/users/enums/role.enum.ts`)
- Gender: `male` | `female`
