# Security (Phase 8)

How the API protects accounts, data and the shop itself: security headers, rate limits, login and password rules, email verification, taking access back, injection and mass-assignment defences, route and ownership checks, the audit log, JWT keys and secrets, and checkout limits. Guide, with the reasons and measured numbers: [phase-8-security.md](./phase-8-security.md). Its last section maps every item to the OWASP API Security Top 10 (2023).

## Where the code is

| Path | What |
|------|------|
| [`src/app.setup.ts`](../src/app.setup.ts) | Same in production and tests: `trust proxy`, request context, helmet, CORS, `RejectOperatorsPipe`, `ValidationPipe({ whitelist })` |
| [`src/common/request-context.ts`](../src/common/request-context.ts) | `X-Request-Id` (the client's, if short and plain, else a UUID), kept per request with `AsyncLocalStorage` |
| [`src/common/filters/all-exceptions.filter.ts`](../src/common/filters/all-exceptions.filter.ts) | `5xx`: logged with the stack, the client sees only a generic message. `429`: sets `Retry-After` |
| [`src/common/rate-limit/`](../src/common/rate-limit) | `RATE_LIMITS` table, `RateLimiterService` (Redis fixed windows), the throttler's Redis storage and guard |
| [`src/common/pipes/reject-operators.pipe.ts`](../src/common/pipes/reject-operators.pipe.ts) | Refuses any body/query key starting with `$`, and bodies nested deeper than 32 levels |
| [`src/common/validators/is-text-map.ts`](../src/common/validators/is-text-map.ts) | `@IsTextMap()`: an object of short text values (variant `options`) |
| [`src/auth/password-policy.ts`](../src/auth/password-policy.ts), [`common-passwords.ts`](../src/auth/common-passwords.ts) | Password rules: 8 characters to 72 bytes, not personal info, not common |
| [`src/auth/auth.service.ts`](../src/auth/auth.service.ts) | Login: failure counters, the same bcrypt work for unknown emails (`dummyHash`); tokens carry `iatMs` |
| [`src/auth/one-time-tokens.service.ts`](../src/auth/one-time-tokens.service.ts) | Email links (reset, verification): only the SHA-256 is stored; used once; per purpose |
| [`src/auth/email-verification.service.ts`](../src/auth/email-verification.service.ts) | Verify, resend (3 per hour) |
| [`src/auth/access-revocation.service.ts`](../src/auth/access-revocation.service.ts) | The per-user "valid after" date in Redis |
| [`src/auth/jwt-keys.ts`](../src/auth/jwt-keys.ts), [`strategies/jwt.strategy.ts`](../src/auth/strategies/jwt.strategy.ts) | `kid`, `HS256` only, current + previous secret; the "valid after" check |
| [`src/users/me.controller.ts`](../src/users/me.controller.ts) | `GET`/`PATCH /users/me` with its own small DTO |
| [`src/audit/`](../src/audit) | Audit log: schema (TTL 1 year), `AuditService.record()`, `changesBetween()`, `GET /admin/audit` |
| [`src/orders/checkout.service.ts`](../src/orders/checkout.service.ts) | Verified email, 10 orders per hour, 3 open cash-on-delivery orders |
| [`src/config/env.validation.ts`](../src/config/env.validation.ts) | Settings, and what production refuses |
| [`src/users/mark-existing-users-verified.ts`](../src/users/mark-existing-users-verified.ts) | Migration #6 (`npm run migrate:mark-users-verified`) |

## Settings

| Key | Default | Role |
|-----|---------|------|
| `WEB_PROXY_SECRET` | (none) | Shared with our own web sites, which pass requests on. With it, the API believes the visitor's address in `X-Visitor-IP` ([web-proxy.ts](../src/common/web-proxy.ts)), so limits count per person. Same value as `PROXY_SECRET` in Cloudflare |
| `TRUST_PROXY` | `0` | Proxies in front of the app. `0`: `X-Forwarded-For` is ignored. Behind one load balancer: `1`; Railway: `2`. Wrong value = every user has the proxy's IP (shared limits) |
| `JWT_ACCESS_SECRET` | none | At least 32 characters. Production refuses anything with `change-me` (the example) |
| `JWT_ACCESS_SECRET_PREVIOUS` | unset | Only during a key rotation: the old secret, still accepted |
| `JWT_ACCESS_EXPIRES` | `15m` | `30s`, `15m`, `1h`...; more than `1h` refuses to start |
| `EMAIL_VERIFY_URL` | `http://localhost:3000/verify-email` | The page that receives `?token=` from the email |
| `PAYMENT_PROVIDER` | `fake` | Production: `paymob` or `xpay` only (the fake webhook secret is public) |
| `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` | `minioadmin` | Production: required, never `minioadmin` |

Redis is needed by every request: rate limits and the "valid after" check read it. If Redis is down, requests fail (`500`) rather than skip a check ("fail closed"); run Redis with a replica in production.

## Rate limits

All counters are in Redis, so they hold across servers. Over a limit: `429 TOO_MANY_REQUESTS`, `data: { retryAfter }` and the `Retry-After` header (seconds).

| Name | Limit | Counted per |
|------|-------|-------------|
| every route (default) | 300 / minute | IP + route |
| `POST /auth/login` | 50 / 15 min | IP |
| `POST /auth/google` | 50 / 15 min | IP |
| login **failures** | 5 / 15 min | IP + email (reset by a success) |
| login **failures** | 20 / hour | email (no lockout: the owner can still log in from elsewhere after it ends) |
| `POST /auth/web/login`, `POST /auth/web/refresh` | as the two routes for apps (failures are counted together) | IP |
| `POST /auth/register` | 10 / hour | IP |
| `POST /auth/refresh` | 60 / minute | IP |
| `POST /auth/forgot-password` | 10 / hour per IP, 3 / hour per email | |
| `POST /auth/verify-email/resend` | 3 / hour | user |
| `POST /admin/uploads` | 30 / minute | admin |
| placed orders (`POST /checkout`) | 10 / hour | user (only orders really placed count) |
| `POST /checkout/guest` | 60 / 15 min | IP |
| placed orders without an account | 20 / hour | IP |
| `POST /guest-orders/find` | 20 / 15 min | IP |
| wrong order numbers for one mobile | 10 / hour | mobile number (hashed), from any IP |
| open cash-on-delivery orders | 3 at once | user, or mobile number for a guest (`409 TOO_MANY_OPEN_ORDERS`) |
| orders waiting for a Fawry number to be paid | 3 at once | user, or mobile number for a guest (`409 TOO_MANY_UNPAID_ORDERS`) |

Payment webhooks are never rate limited (the provider must always get through). Lists answer at most **100 rows** (`?limit=` above that: `400`).

## Accounts

- **Passwords:** 8 characters minimum, 72 bytes maximum (bcrypt's limit), not the email / name / a repeat or run (`aaaaaaaa`, `12345678`), not on the common list. No "must contain a digit" rules. Refused: `400 WEAK_PASSWORD`, `data.reason`: `TOO_SHORT`, `TOO_LONG`, `SAME_AS_PERSONAL_INFO`, `COMMON_PASSWORD`. Checked on register, admin create/update, and reset.
- **Login** takes the same time whether the email exists or not, and answers the same `401`.
- **Register** with a used email: `409` (decision 3).
- **Email verification:** sign-up sends a link (24 hours, one use). Everything works without it, also checkout (since the website's Step 7: a guest orders without any email). Changing the email (admin) clears the verification. Users from before Phase 8: migration #6 marks them verified.
- **Taking access back:** access tokens live 15 minutes. A per-user "valid after" date makes older tokens fail at once (`401`), set on: role change (both ways), delete, password change (reset or admin; also ends every session), logout-all. Plain logout ends that device's refresh token; its access token lives until it expires.
- **JWT keys:** `HS256` only; the header's `kid` names the secret. Rotation, with nobody logged out: put the current secret in `JWT_ACCESS_SECRET_PREVIOUS`, set a new `JWT_ACCESS_SECRET`, deploy, wait 15 minutes, remove the previous one, deploy. If the old secret leaked: skip the wait (everyone refreshes once).

## Input

- Every DTO field has a type check (a unit test enforces it), so `{ "$ne": null }` where a value is expected is a `400`.
- Any key starting with `$`, anywhere in a body or query: `400 OPERATOR_NOT_ALLOWED`, `data.path` (like `email.$ne`). A `$` inside a value is fine.
- Unknown fields are dropped silently (`whitelist`, decision 5), never saved.
- Query strings are parsed by Express 5's `simple` parser: `?a[$ne]=x` is a plain key, never an object (a test pins it).

## Who can call what

Every route is in [`test/route-access.e2e-spec.ts`](../test/route-access.e2e-spec.ts): `public`, `guest-or-user` (the cart), `user`, `admin`. A new route fails that test until it's added, on purpose. Everything under `/admin` is admin-only. The admin catalog reads (`GET /products`, `/categories`, `/attributes`) are admin-only since Phase 8 (decision 7): shoppers use `/store`. Someone else's address or order is always `404`, never `403`.

## Audit log (`audit_logs`)

One line per admin change, in the same transaction as the change: `{ action, actor: { userId, role, ip }, target: { kind, id }, changes, requestId, createdAt }`. `changes` lists `{ field: { from, to } }`, only what really changed; secrets (`password`, tokens) become `"changed"`. Kept 1 year (TTL index), never updated or deleted by the app.

Actions: `product.create|update|delete|archive`, `variant.create|update|delete`, `inventory.adjust`, `category.create|update|delete`, `user.create|update|delete`, `order.status` (admin status changes and admin cancels), `order.refund`, `upload.cleanup`. Shopper actions are not logged.

## Endpoints added in Phase 8

| Method | Path | Who | Notes |
|--------|------|-----|-------|
| POST | `/auth/verify-email` | public | `{ token }` → `200 { emailVerifiedAt }`. `400 VERIFY_TOKEN_INVALID` (unknown, used, expired, or the email changed since) |
| POST | `/auth/verify-email/resend` | user | `200`. `409 EMAIL_ALREADY_VERIFIED`, `429` (3 per hour) |
| GET | `/users/me` | user | My profile (never the password) |
| PATCH | `/users/me` | user | `{ name?, phone?, gender? }` only; anything else is dropped |
| GET | `/admin/audit` | admin | Newest first. `?group=&search=&from=&to=&targetKind=&targetId=&actor=&limit=` (≤ 100). With `page=`: `{ data, page, totalPages }`. Without: `after=` → `{ data, nextCursor, hasMore }`. Each line has the names of the thing and of the person, looked up when you read it |
| GET | `/admin/audit/:id` | admin | One line. `404` when it is gone (lines are kept for a year) |
| GET | `/admin/audit/group-counts` | admin | `{ total, byGroup: { products, orders, users, categories, coupons, reviews, system } }`, with the same filters except `group` |
| GET | `/admin/audit/totals` | admin | `{ today, week, refunds, deleted }`: what admins did, without the server's own cleanup. The last two are about 30 days |

Every answer has an `X-Request-Id` header (the client may send its own: up to 64 characters of letters, digits, `.`, `_`, `-`).

## Error codes

| Code | Status | When |
|------|--------|------|
| `TOO_MANY_REQUESTS` | 429 | any limit; `data.retryAfter` + `Retry-After` header |
| `WEAK_PASSWORD` | 400 | `data.reason` as above |
| `VERIFY_TOKEN_INVALID` | 400 | a bad, used or expired verification link |
| `EMAIL_ALREADY_VERIFIED` | 409 | resend when already verified |
| `OPERATOR_NOT_ALLOWED` | 400 | a `$` key; `data.path` |
| `BODY_TOO_DEEP` | 400 | a body nested deeper than 32 levels |
| `WEB_CLIENT_HEADER_REQUIRED` | 403 | `/auth/web/*` without `X-Web-Client: 1` (CSRF) |
| `TOO_MANY_OPEN_ORDERS` | 409 | a 4th open cash-on-delivery order; `data: { open, max }`, `null` for a guest |
| `TOO_MANY_UNPAID_ORDERS` | 409 | a 4th card order while 3 wait for a Fawry payment; `data: { open, max }`, `null` for a guest |
| `GUEST_ORDER_TOO_BIG` | 409 | more than 30 pieces, cash, no account |
| (no code) | 401 | `This session has ended, log in again`: the token was taken back (refresh, or log in) |

## Tests

`security-defaults`, `trust-proxy`, `rate-limits`, `passwords`, `login-timing`, `email-verification`, `revoke-access`, `injection`, `mass-assignment`, `route-access`, `ownership-matrix`, `audit-log`, `jwt-keys`, `resource-limits`, `checkout-limits`, `web-login` (`.e2e-spec.ts`), and unit tests: `password-policy.spec`, `dto-type-checks.spec`, `reject-operators.pipe.spec`, `audit-changes.spec`, `secrets-in-git.spec`, `env.validation.spec`.

## Flutter contract

- **Any `429`:** wait `Retry-After` seconds; show "try again in N minutes" on login, sign-up and checkout.
- **Any `401`:** refresh once, then retry. If refresh fails too, go to login. Since Phase 8 this also happens after an admin changes the user's role, deletes them, or changes their password, and after "log out of all devices". Tokens last 15 minutes now, so refreshes are more frequent.
- **Sign-up:** show "check your email". The email link opens `EMAIL_VERIFY_URL?token=...`: send `POST /auth/verify-email { token }`. Show a banner while `emailVerifiedAt` is `null` (`GET /users/me`), with a "send again" button (`POST /auth/verify-email/resend`).
- **Checkout:** `409 TOO_MANY_OPEN_ORDERS` → "you have 3 orders on the way; wait for one or cancel one"; `429` → wait.
- **Passwords:** show the `WEAK_PASSWORD` reason in plain words; don't add "needs a digit" rules on the phone (the server doesn't have them).
- **Profile:** edit with `PATCH /users/me` (name, phone, gender). Email and password changes aren't there yet.
- **Shopper screens:** only `/store/...` for products and categories (`/products`, `/categories`, `/attributes` are admin-only).
- **Lists:** `?limit=` at most 100.
- Optional: send an `X-Request-Id` (a UUID) with each request and show it in error reports.
