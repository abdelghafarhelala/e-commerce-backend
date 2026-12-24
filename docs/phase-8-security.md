# Phase 8: Security hardening

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 7](./phase-7-files-images.md) merged.

This guide is written for someone **learning** backend. Every new word is explained the first time it appears, and there is a **word list** right below. If a sentence still doesn't make sense, that's a bug in this guide: ask, and we fix the guide.

---

## Words you will meet (read this first)

| Word | What it means, in plain words |
|---|---|
| **Attacker** | Anyone who uses our API in a way we didn't intend: a bored teenager, a script that tries a million passwords, a competitor scraping prices. Most attacks are **automated**, not a genius typing. |
| **Brute force** | Trying passwords one after another until one works. A script can try thousands per minute. |
| **Credential stuffing** | Taking email + password pairs leaked from **another** website, and trying them on ours. It works because people reuse passwords. |
| **Rate limit** | "At most N requests per minute from you." Past that, the answer is `429 Too Many Requests`. We built a small one in Phase 5 (forgot-password); this phase does it everywhere it matters. |
| **Account enumeration** | Finding out **which emails have an account**, for example because login says "wrong password" for real accounts and "no such user" for the others. That list is the first step of credential stuffing. |
| **Timing attack** | Learning a secret from **how long** an answer takes. If login answers in 2 ms for unknown emails and 80 ms for real ones (checking a password is slow), the clock reveals which emails exist, even when the message is the same. |
| **Security headers** | Extra lines in every HTTP answer that tell the **browser** to be careful: "don't show this page inside another site", "never load this over plain http". `helmet` adds a good set in one line. |
| **IDOR / BOLA** | "Insecure Direct Object Reference" / "Broken Object Level Authorization": user B reads user A's order just by changing the id in the URL. Phase 3 fixed it for orders; this phase checks **every** resource. |
| **BFLA** | "Broken Function Level Authorization": a shopper calls an **admin** endpoint and it works because someone forgot the guard. |
| **Mass assignment** | The app copies the request body into the database, and the attacker adds a field we didn't expect, like `"role": "admin"`. |
| **NoSQL injection** | Sending a MongoDB **operator** instead of a value: `{ "email": { "$ne": null } }` means "any email that isn't null", i.e. *the first user*. |
| **One-time token** | A long random code sent by email (a "magic link"). It works **once**, expires, and we store only its **hash** (like a password), so a stolen database can't use it. Phase 5 built one for password reset. |
| **Hash** | A one-way fingerprint of a value. From the hash you can check a value, but not get it back. |
| **Access token / JWT** | The short-lived "ticket" the app sends with each request (Phase 1). It's **signed**, so we can trust it without asking the database. The catch: we can't easily take it back before it expires. |
| **Key rotation** | Replacing a secret (like the JWT signing key) with a new one, **without** logging everybody out. |
| **Audit log** | A diary of important actions: *who* changed *what*, *when*, from *what* to *what*. "Who set this price to 1 EGP?" becomes a database query instead of a mystery. |
| **OWASP API Security Top 10** | A famous list of the 10 most common API security mistakes, written by security experts. It's the shared vocabulary of every security review. |

---

## Why this phase exists

The API works, it's fast, and it handles money and files. But we mostly tested that it does the right thing for **honest** users. This phase asks: *what does it do for a dishonest one?*

Here is what an attacker can do **today** (checked in the code before writing this guide):

| Problem | What happens today | Where |
|---|---|---|
| Unlimited login attempts | A script can try passwords forever on `/auth/login`. Only forgot-password and uploads have a limit | `auth.controller.ts` |
| Weak passwords accepted | `register` accepts a **4-character** password (`MinLength(4)`). Reset already needs 8 | `create-user.dto.ts` |
| The clock tells which emails exist | Login skips the slow password check when the email is unknown, so unknown emails answer much faster | `auth.service.ts` `login()` |
| Registration tells which emails exist | `409` "email already exists" | `users.service.ts` |
| No email verification | Anyone can register with **someone else's** email | — |
| No security headers | No `helmet` | `main.ts` |
| A demoted or deleted admin keeps admin powers | The role is **inside** the access token, which lives 90 minutes and is never checked again | `jwt.strategy.ts` |
| Unexpected errors are silent | The global error filter turns any crash into `500` but **logs nothing**, so we'd never know | `all-exceptions.filter.ts` |
| No audit log | "Who changed this price?" has no answer (orders have a status history; nothing else does) | — |
| One JWT secret, forever | Changing it logs every user out at once, so in practice nobody ever changes it | `env.validation.ts` |

What is **already good** (we keep it, and add tests that prove it):
- `ValidationPipe` with `whitelist: true`: unknown fields are dropped, so `"role": "admin"` on register never reaches the service (and `register()` forces `role: user` anyway).
- DTO types: `LoginDto.email` has `@IsEmail()`, so `{ "$ne": null }` is refused with `400`. We'll understand **why** that matters, and look for places without such a check.
- Orders, addresses and uploads already answer `404` to other users (Phases 3 and 7).
- Password reset tokens are one-time, hashed, and expire (Phase 5).
- Refresh tokens are opaque, hashed, rotated, and reuse is detected (Phase 1).

**The goal of this phase:** make the dangerous things **expensive** (rate limits), **invisible** (no enumeration), **impossible** (tests for injection, mass assignment, IDOR, missing guards), and **traceable** (audit log).

Same rule as every phase: **write the test first, watch it fail, then make it pass.** For security, that rule matters even more: a security fix without a test that attacks it is a guess.

---

## The steps

```
Step 0   Safer defaults: security headers, the real client IP, logging crashes
Step 1   Rate limiting everywhere it matters (one shared counter in Redis)
Step 2   Login and passwords: no timing leak, stronger passwords
Step 3   Email verification (one-time tokens, like password reset)
Step 4   Taking access back: role changes and deleted users take effect quickly
Step 5   Injection and mass assignment: attack our own DTOs
Step 6   Ownership everywhere: an automatic check of every route
Step 7   The audit log: who changed what, when
Step 8   Secrets: rotating the JWT key without logging everyone out
Step 9   The OWASP API Top 10, one by one, against our code
```

Each step is one commit, with its own tests.

---

## Step 0: Safer defaults

### 0.1 Security headers (`helmet`)

`helmet` is a small middleware that adds about a dozen headers to every answer. For an API used by a mobile app, most of them protect the **browser** pages we do serve: Swagger (`/docs`), the queue dashboard (`/admin/queues`), and the admin web app if it's ever opened from our domain.

| Header | What it tells the browser |
|---|---|
| `Strict-Transport-Security` | "Only ever talk to me over https" (matters in production, Phase 11) |
| `X-Content-Type-Options: nosniff` | "Trust my `Content-Type`, don't guess" |
| `X-Frame-Options` / `frame-ancestors` | "Don't show me inside another site's page" (stops "clickjacking") |
| `Content-Security-Policy` | "Only run scripts from these places" |
| (removes) `X-Powered-By: Express` | Stops telling attackers which framework we use |

**The trap:** Swagger UI and Bull Board run inline scripts. A strict `Content-Security-Policy` breaks them. We'll test that `/docs` still loads, and relax the policy **only for those pages** if needed.

### 0.2 The real client IP (`trust proxy`)

Rate limits count "per IP". In production our app sits behind a load balancer (Phase 11), so every request seems to come from the **load balancer's** IP: one counter for the whole world, and one attacker blocks everyone. The real IP is in the `X-Forwarded-For` header, but that header can be **faked** by anyone when there is no proxy. So: a new setting `TRUST_PROXY` (default: off), and the app trusts the header only when it's set. A test proves a faked header is ignored by default.

### 0.3 Crashes are logged, never shown

Today a crash becomes `500 Internal server error` (good: no stack trace leaks to the attacker) but **nothing is logged** (bad: we'd never know). The filter will log unexpected errors with the method, the path and the stack, and keep answering the same short message.

**Tests:** the headers are present; `X-Powered-By` is gone; `/docs` still works outside production; a faked `X-Forwarded-For` doesn't change `req.ip` by default; a crashing route answers a short `500` and writes one log line.

---

## Step 1: Rate limiting

### 1.1 Which limit, where

A limit must be **per something**. Per IP alone doesn't stop credential stuffing (attackers rent thousands of IPs). Per account alone lets an attacker **lock a real user out** by failing on purpose. So, for login, we use both, and neither locks anyone out for long:

| Endpoint | Limit (proposal) | Counted per |
|---|---|---|
| `POST /auth/login` | 5 failures / 15 min | IP + email |
| `POST /auth/login` | 50 / 15 min | IP |
| `POST /auth/login` | 20 failures / hour | email (slows down an attack spread over many IPs) |
| `POST /auth/register` | 10 / hour | IP |
| `POST /auth/refresh` | 60 / min | IP |
| `POST /auth/forgot-password` | already: 10 / hour per IP, 3 / hour per email | (Phase 5) |
| `POST /auth/verify-email/resend` (Step 3) | 3 / hour | user |
| Everything else | 300 / min | IP (or user when logged in) |

Over the limit: `429 TOO_MANY_REQUESTS` with a **`Retry-After`** header (seconds to wait), so the app can show "try again in 4 minutes".

**Only failures count** for the per-email login limit: a user who logs in correctly 10 times isn't slowed down.

### 1.2 How

The roadmap names `@nestjs/throttler`: NestJS's official rate-limit guard. You put `@Throttle({ ... })` on a route, it counts and answers `429`. By default it counts **in memory**, so 3 API servers would each give the attacker 3× the limit. It lets us plug in a **storage**: we write a small one (about 30 lines) on top of our Redis, so every server shares the same counters. Our Phase 5 `RateLimiterService` becomes the storage's core (or is replaced by it).

The per-email "failures only" counter doesn't fit a decorator (the route doesn't know the email is wrong before running), so `AuthService.login()` counts it itself, like forgot-password does.

**Tests:** the 6th wrong password from the same IP for the same email → `429` with `Retry-After`; the right password still works for **another** email from that IP; two app instances (like the Phase 5 schedules test) share one counter; after the window, it works again (moved clock, not a real 15-minute wait); a correct login doesn't count toward the per-email limit.

---

## Step 2: Login and passwords

### 2.1 No timing leak

Checking a password with bcrypt takes about 50–100 ms **on purpose** (that's what makes stolen hashes slow to crack). Today, an unknown email skips it and answers in a few ms. Fix: when the user doesn't exist, compare against a **dummy hash** anyway, so both cases take the same time.

**Test:** measure 20 logins with an unknown email and 20 with a real email and a wrong password; the averages must be within ~20% (we'll print the real numbers before and after).

### 2.2 Registration doesn't reveal accounts (decision 3)

Today `register` with a used email answers `409`. Options:
- **Keep the `409`** (simple; most shops do this, and the rate limit makes listing slow).
- **Always answer the same**, and send the existing user an email: "someone tried to register with your address". This needs email verification (Step 3) to make sense.

### 2.3 Stronger passwords

- Minimum **8** characters (today 4), maximum **72 bytes** (bcrypt silently ignores everything after 72 bytes: a 100-character password and its first 72 characters would be the same password).
- Refuse a password equal to the email or the name.
- Refuse the most common passwords (a small list of a few thousand, shipped as a file: `123456789`, `password1`, `qwerty123`...).
- No "must contain a symbol" rules: they make passwords harder to remember, not harder to guess (this is current NIST advice).

Existing users keep their passwords; the new rules apply on register, reset, and admin-created users.

**Tests:** each rule refused with `400 WEAK_PASSWORD` and a reason; the 72-byte limit counts **bytes**, not characters (Arabic letters are 2 bytes each in UTF-8).

---

## Step 3: Email verification

Without it, anyone can register `ahmed@gmail.com` without owning it: receipts and reset links then go to the real Ahmed, or he can't register himself.

**How**, reusing Phase 5's password-reset pattern:
1. `register` creates the user with `emailVerifiedAt: null` and sends a link with a one-time token (random, **hashed** in the database, valid 24 hours, one use).
2. `POST /auth/verify-email { token }` → sets `emailVerifiedAt`. Used, expired or unknown → `400 VERIFY_TOKEN_INVALID`.
3. `POST /auth/verify-email/resend` (logged in) → a new link; the old one stops working. Rate limited.
4. Changing the email (admin `PATCH /users/:id`) clears `emailVerifiedAt`.

The password-reset tokens and these tokens are the same idea, so we'll make **one** small "one-time token" helper used by both (with a `purpose` field so a reset token can't verify an email).

**What does an unverified user lose?** That's decision 2. The recommendation: they can browse, use the cart and log in, but **checkout** answers `403 EMAIL_NOT_VERIFIED`.

Existing users (and the seed's users) are marked verified by a migration, so nobody is suddenly blocked.

**Tests:** register → one email in the outbox/queue with a link; the link works once; a second use, an expired link, a reset token used here → `400`; checkout before/after verifying; the token is stored hashed (the database never contains the link's token).

---

## Step 4: Taking access back

The access token says `role: admin` and is valid for **90 minutes**. If we demote that admin, or delete a user, or the user presses "log out of all devices", the token keeps working until it expires. Three ways to fix it:

| Option | How | Cost |
|---|---|---|
| A. Shorter tokens | 15 minutes instead of 90; the app refreshes more often (it already knows how) | Up to 15 min of "old" access; more refresh calls |
| B. Check on every request | The guard checks the session (and the user's current role) in Redis on each request | One Redis read per request (~0.2 ms); the token is no longer "self-contained" |
| C. A "valid after" date | On demote / delete / logout-all, store "tokens issued before now are invalid" for that user (in Redis), checked by the guard | One Redis read per request, but only a tiny key |

The recommendation (decision 4) is **A + C**: 15-minute tokens, and a per-user "valid after" date set on role change, delete, password change and logout-all. Refresh already reads the database, so a demoted admin's next refresh gets a `user` token.

**Tests:** demote an admin → their **existing** token gets `401` on the next admin request; delete a user → `401`; `logout-all` → the other devices' access tokens get `401` (today they keep working until expiry); a normal token is unaffected.

---

## Step 5: Injection and mass assignment

### 5.1 Why `{ "$ne": null }` doesn't work on us (and where it could)

MongoDB queries are **objects**. If code does `findOne({ email: body.email })` and the body is `{ "email": { "$ne": null } }`, the query becomes "email not null": the first user in the database. In SQL, injection means *building a string*; in MongoDB, it means *passing an object where a value was expected*.

We are protected by **types**: `@IsEmail()`, `@IsMongoId()`, `@IsString()` refuse objects. The danger is any field **without** such a check, or a query built from `req.query` / `req.body` directly. We'll:
- write a test that sends `{ "$ne": null }`, `{ "$gt": "" }` and `{ "$regex": ".*" }` to every field of login, reset, the storefront filters, the admin order search, and checkout, and expects `400` (never `200` with data);
- grep for queries built from raw input and fix any we find;
- turn on Mongoose's `sanitizeFilter` (it wraps operators that come from values) as a **second** guard;
- decide (decision 5) whether to turn on `forbidNonWhitelisted`: unknown fields answer `400` instead of being silently dropped. Safer and clearer for the app developer, but any old app sending an extra field breaks.

### 5.2 Mass assignment

- `register` can't set `role` (tested again, and `emailVerifiedAt` added to the test).
- `PATCH /users/:id` (admins only) can set anything in `UpdateUserDto`, including `role` and `password`. That's intended, but every such change goes to the audit log (Step 7) and revokes access (Step 4).
- A future "edit my profile" endpoint must use its **own** small DTO (name, phone, gender), never `UpdateUserDto`. We'll add `PATCH /users/me` now with that DTO, and a test that `role`, `email`, `password`, `emailVerifiedAt` sent there change nothing.
- Products, orders: the same test pattern for fields like `minPrice`, `inStock`, `status` of an order, `total`: computed or protected fields must never be writable from the body.

---

## Step 6: Ownership everywhere

Phases 3 and 7 tested IDOR **resource by resource**. The risk is the **next** route someone adds and forgets. So we add two automatic tests:

1. **Every route is listed and classified.** A test walks all the app's routes (Nest can list them) and checks each one is either public (on a short, explicit allow-list), or has the JWT guard; every route under `/admin` or with `@Roles(Admin)` refuses a shopper (`403`). A new route that isn't classified **fails the test**. This catches BFLA.
2. **The ownership matrix.** For each user-owned thing (order, address, cart, session, upload, payment), user B tries to read, change and delete user A's: all `404`. (`404`, not `403`: "it exists but isn't yours" would itself leak that it exists.)

---

## Step 7: The audit log

A new collection `audit_logs`:

```
{ at, actor: { userId, role, ip }, action: 'product.update', target: { kind: 'product', id },
  changes: { price: { from: 19999, to: 100 } }, requestId }
```

- Written **in the same transaction** as the change it describes (like the outbox): if the change rolls back, so does the log line, and there's never a change without its line.
- **What** is logged: admin actions on products, variants (price, stock adjustments, discounts), categories, users (role, email, password reset by an admin), orders (status, refunds), uploads cleanup runs. Not shopper actions (that's normal traffic, not "who did this?").
- **Never** logged: passwords, tokens, card data. A test checks a password change logs `password: changed`, never the value.
- **Append-only:** no update or delete endpoint; the app's code never updates it. (A database user that can only insert is Phase 11.)
- Kept for a time limit (decision 6), with a TTL index.
- `GET /admin/audit?targetKind=product&targetId=...` and `?actor=...`, newest first, cursor paging (Phase 6).

How to write it: explicit calls (`audit.record(...)` in each service method, inside the transaction) versus an interceptor that guesses from the route. Explicit is more code, but it knows the **before** and **after** values, which is the whole point. We'll use explicit calls.

**Tests:** changing a price writes one line with `from`/`to`; a failed change writes nothing; the actor is the admin from the token, never a field in the body; shoppers get `403` on `/admin/audit`.

---

## Step 8: Secrets

### 8.1 Rotating the JWT key

Today: one `JWT_ACCESS_SECRET`. Changing it makes every access token invalid at once (every user gets `401` and must refresh). The usual fix: each token carries a **key id** (`kid`) in its header. We keep **two** secrets:

- `JWT_ACCESS_SECRET` (current: signs new tokens, `kid` = a short fingerprint of it),
- `JWT_ACCESS_SECRET_PREVIOUS` (optional: still **accepted** for verification).

Rotation = move current to previous, set a new current, wait one token lifetime (15 min), remove previous. Nobody notices. We also pin the algorithm (`HS256`), so a token can never choose its own.

### 8.2 Keeping secrets out of git

- `.env` is already ignored. A test (or a CI step, Phase 10) fails if a file named `.env*` (other than `.env.example`) is tracked.
- We scan the git history once for anything that looks like a key, with a free tool (`gitleaks`), and write down the result.
- Production refuses to start with the **example** secrets (for example `minioadmin`, or a JWT secret copied from `.env.example`).

**Tests:** a token signed with the previous secret still works; one signed with an unknown secret → `401`; `alg: none` → `401`; the app refuses to start in production with a default secret.

---

## Step 9: The OWASP API Security Top 10 (2023)

We read the list together and fill this table with **evidence** (a test name or a file), not feelings:

| # | Name, in plain words | Our answer |
|---|---|---|
| API1 | **Object level authorization**: can I see someone else's thing? | Step 6 matrix; Phases 3, 7 |
| API2 | **Authentication**: can I guess or steal my way in? | Steps 1–4, 8; Phase 1 sessions |
| API3 | **Object property level authorization**: can I read or write a field I shouldn't? (mass assignment, leaking `password`) | Step 5; `select: false` on password |
| API4 | **Unrestricted resource consumption**: can I make the server work too hard? | Step 1; Phase 6 page limits; Phase 7 upload size and pixel limits |
| API5 | **Function level authorization**: can a shopper call an admin route? | Step 6 route test |
| API6 | **Sensitive business flows**: can a bot abuse a normal feature? (buying all the stock, mass sign-ups) | Rate limits, checkout reservation (Phase 4); discuss the rest |
| API7 | **Server-side request forgery**: can I make the server fetch a URL I choose? | Phase 7: we stopped accepting image URLs; payment webhooks don't fetch |
| API8 | **Security misconfiguration**: headers, CORS, debug pages | Step 0; Phase 1 CORS; Swagger off in production |
| API9 | **Improper inventory**: old or forgotten endpoints still running | Step 6 route list |
| API10 | **Unsafe consumption of APIs**: trusting what a partner API sends | Phase 4 webhook signatures and reconciliation |

Then: `docs/13-security.md` (the reference), and the module map / env table in `00-overview.md`.

---

## When something goes wrong

| What you see | Why it happens | What to do |
|---|---|---|
| Everyone gets `429` at once in production | `TRUST_PROXY` is off behind a load balancer: one IP for everybody | Set `TRUST_PROXY` to the number of proxies in front of the app |
| Rate limits stop working with 2 servers | The counter is in memory, not Redis | Check the Redis storage is registered |
| Tests fail with `429` | Tests share counters | Tests reset Redis db 15 between files (already done), or use a fresh IP/email per test |
| `/docs` is a blank page | Usually a login typed in the URL (`http://user:pass@...`) breaks the page's own requests. (Step 0 checked: Swagger works with the strict policy) | Open `/docs` without credentials in the URL; check the browser console for CSP errors |
| A shopper gets `409 TOO_MANY_OPEN_ORDERS` | 3 cash-on-delivery orders are still open (decision 8) | Deliver or cancel one; card orders aren't limited this way |
| An admin "still has access" after being demoted | Old token, Step 4 not applied | Check the "valid after" key is written on role change |
| Users logged out after a deploy | The JWT secret changed without keeping the previous one | Step 8 rotation order |
| Login slow for everyone | bcrypt cost too high for the server | The dummy-hash compare doubles nothing; check the cost factor (10) |

---

## Decisions for you (before we start)

1. **Login limits:** the numbers in Step 1 (5 failures per IP + email per 15 min, 20 failures per email per hour, 50 per IP per 15 min). Recommended: as written. Stricter numbers annoy real users who forgot their password; looser ones help attackers.
2. **Unverified email:** what can't an unverified user do? Recommended: **checkout only** is blocked (`403 EMAIL_NOT_VERIFIED`); browsing, cart and login work. Alternatives: block login entirely (stricter, more support requests), or block nothing and only show a banner.
3. **Registration with a used email:** keep `409` (recommended for now: simple, and rate limited), or always answer "check your email" and notify the owner?
4. **Taking access back:** recommended **A + C** (15-minute access tokens + a per-user "valid after" date). Alternative: B (check the session on every request).
5. **Unknown fields:** keep silently dropping them (recommended, like today), or answer `400` (`forbidNonWhitelisted`)?
6. **Audit log retention:** recommended **1 year** (TTL index). Forever is possible but grows without limit.

**Your answers:** all 6 recommended options were accepted.

1. Login limits as written: 5 failures / 15 min per IP + email, 50 / 15 min per IP, 20 failures / hour per email. Only failures count for the email limits; no lockout. Over the limit: `429` + `Retry-After`.
2. An unverified email blocks **checkout only** (`403 EMAIL_NOT_VERIFIED`). Browsing, cart and login work. A migration marks existing users verified. *(Changed in the website's Step 7: guests order without an email, so accounts don't need a confirmed one either.)*
3. Register with a used email keeps answering `409`.
4. Taking access back: **A + C**. 15-minute access tokens, plus a per-user "valid after" date in Redis, set on role change, delete, password change and logout-all.
5. Unknown fields: `whitelist` keeps dropping them silently (no `forbidNonWhitelisted`).
6. Audit log kept **1 year** (TTL index).
7. *(Added in Step 6.)* The admin catalog reads (`GET /products`, `/categories`, `/attributes` and their `/:id`, `/tree`) are **admins-only**; shoppers use `/store`.
8. *(Added in Step 9.)* Checkout: at most **10 placed orders per hour** per account (`429`), and at most **3 open cash-on-delivery orders** per account (`409 TOO_MANY_OPEN_ORDERS`).

---

## Done checklist

- [x] `helmet` headers; `/docs` still works; `X-Powered-By` gone
- [x] `TRUST_PROXY` setting; a faked `X-Forwarded-For` is ignored by default
- [x] Unexpected errors are logged, never shown
- [x] Rate limits in Redis (shared by every server) on login, register, refresh, resend, and a global default; `429` + `Retry-After`
- [x] Login: no timing difference between unknown and known emails
- [x] Password rules: 8 to 72 bytes, not the email/name, not a common password
- [x] Email verification with one-time hashed tokens; checkout needs a verified email (per decision 2); migration marks existing users verified
- [x] Demote / delete / logout-all / password change take effect within seconds
- [x] Injection tests on every input that reaches a query; a second guard on (`RejectOperatorsPipe` instead of `sanitizeFilter`: see Step 5 notes)
- [x] Mass assignment tests; `PATCH /users/me` with its own small DTO
- [x] Route classification test (every route public, logged-in, or admin) and the ownership matrix
- [x] Audit log in the same transaction; no secrets in it; `GET /admin/audit`
- [x] JWT key rotation with `kid`; algorithm pinned; production refuses default secrets
- [x] Git history scanned for secrets (our own scan; `gitleaks` not run: see Step 8 notes)
- [x] OWASP Top 10 table filled with evidence
- [x] `docs/13-security.md` written; Flutter changes shared (its "Flutter contract" section)
- [x] PR merged into `master` (#14)

---

## After this phase, you should be able to explain (in your own words)

- Why a rate limit is counted per IP **and** per account, and why we don't lock accounts.
- How a clock can leak which emails have an account, and how a dummy hash fixes it.
- Why a signed token can't be "taken back", and two ways to live with that.
- What NoSQL injection is, why our DTOs stop it, and where they wouldn't.
- What mass assignment is, and why each endpoint should have its own DTO.
- The difference between IDOR/BOLA and BFLA, and how one test can catch the next forgotten guard.
- Why the audit log is written in the same transaction, and what must never be in it.
- How to change a signing secret without logging anybody out.
- At least 5 of the OWASP API Top 10, with an example from our own code.

---

## What actually happened

This section is filled in **while** we build the phase: what we did, the real numbers from our own computer, and the surprises.

**The computer:** Apple M1, 8 GB RAM, Node 26, Docker (OrbStack).

### Step 0: Safer defaults

**What we built:**
- **`helmet`** (version 9, 116 KB) in `configureApp()` ([`src/app.setup.ts`](../src/app.setup.ts)), so the app and the e2e tests get the same headers. Every answer, errors included, now has `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, a `Content-Security-Policy` and `Referrer-Policy: no-referrer`. `X-Powered-By: Express` is gone.
- **`TRUST_PROXY`**, a new setting: the **number** of proxies in front of the app (default `0`). With `0`, `X-Forwarded-For` is ignored and `req.ip` is the address that really connected. With `1`, the app takes the **last** address in the header (the one our load balancer added), so a fake address the client puts first is skipped. `"true"` (trust every address in the header) is refused on purpose: it would let anyone choose their own IP, and so dodge every per-IP rate limit in Step 1.
- **Crashes are logged.** The global error filter ([`all-exceptions.filter.ts`](../src/common/filters/all-exceptions.filter.ts)) writes one `error` line for every `500`: the method, the path, the error message, and the stack. The client still gets the short `{ statusCode: 500, message: 'Internal server error', data: null }`. The **query string is not logged**, because it can hold secrets (`?token=...` in reset links, and soon in verify links). `404` and `400` are normal answers, not crashes: they are not logged.
- Swagger's setup moved from `main.ts` to [`src/swagger.ts`](../src/swagger.ts), so a test can turn it on. `createTestApp()` got a `controllers` option: test-only routes (one that crashes on purpose, one that shows `req.ip`) that go through the real global filter.

**Numbers:**

| | |
|---|---|
| New tests | 3 unit (the `TRUST_PROXY` setting), 12 e2e (10 headers / pages / IP / crashes, 2 with `TRUST_PROXY=1`) |
| Red first | 3 unit and 9 of 13 e2e failed before the code existed. The 4 already green were true before Step 0: CORS works, the `500` is short, a faked header is ignored (Express's default), `404`/`400` aren't logged |
| Full suites | 101 unit, 392 e2e (49 files), all passing |
| Broken on purpose | `app.use(securityHeaders())` and the crash log removed: 6 tests went red (3 header tests, the 2 page tests, "logged once"). Put back: green |

**Surprises:**

1. **The guide expected Swagger and the queue dashboard to break with a strict policy. They don't.** We first wrote a "relaxed" policy (allowing scripts written inside the page) for `/docs` and `/admin/queues`. Then we checked what those pages really contain: Swagger loads all its scripts from files on our own site, and the dashboard's only "inline" script is a block of JSON data (`type="application/json"`), which browsers never run. We opened both pages in a real browser with the **strict** policy: Swagger showed all 69 endpoints, the dashboard showed the 4 queues, and the console had no policy errors. So there is **one** policy for everything, and no exception to maintain. The tests now check that these pages have no inline scripts, so if a library update adds one, a test fails (instead of a blank page in production).
2. **A setting changed in `beforeAll` is too late.** The `TRUST_PROXY=1` test first set the variable in `beforeAll`, and the app still ignored the header. The settings are checked when `app.module.ts` is **loaded**, which happens at the file's imports, before `beforeAll` runs. The fix: a one-line file, [`test/utils/trust-one-proxy.ts`](../test/utils/trust-one-proxy.ts), imported **first**.
3. **`ts-jest` passed, the compiler didn't.** `getInstance<Express>()` ran fine in the tests, but `nest start` refused it (`getInstance` takes no type argument). Again: always run `tsc --noEmit` too.

### Step 1: Rate limiting

**What we built:**
- **Every limit in one table:** [`src/common/rate-limit/rate-limits.ts`](../src/common/rate-limit/rate-limits.ts) (the numbers of decision 1, plus forgot-password from Phase 5).
- **`@nestjs/throttler` (version 6) on every route** with a guard registered for the whole app ([`app-throttler.guard.ts`](../src/common/rate-limit/app-throttler.guard.ts)). Default: 300 per IP per minute. `@Throttle()` sets a different limit on `login` (50 / 15 min), `register` (10 / hour) and `refresh` (60 / min). Payment webhooks have `@SkipThrottle()`: the provider sends bursts from a few IPs, and a dropped webhook is a lost payment (fake webhooks are refused by the signature anyway).
- **Its counters live in Redis**, not in the memory of one process: [`redis-throttler.storage.ts`](../src/common/rate-limit/redis-throttler.storage.ts) (about 30 lines). It uses our Phase 5 `RateLimiterService`, which got two new methods: `consume()` (count one hit and say how many seconds are left in the window) and `blockedFor()` (read without counting).
- **Wrong passwords are counted by `AuthService.login()` itself** (the route can't know if the password is wrong before it runs): 5 per IP + email in 15 minutes, 20 per email in an hour. Unknown emails are counted exactly like real ones. A correct login doesn't count, and it clears the IP + email counter (the typos you made before you remembered your password). It does **not** clear the per-email counter: that one may be an attack from other IPs. The emails are hashed in the Redis keys.
- **One answer for every limit:** `429`, `code: TOO_MANY_REQUESTS`, `data: { retryAfter }`, and the `Retry-After` header (seconds). The error filter adds the header to any `429` that has `retryAfter`, so forgot-password and upload links (Phases 5 and 7) send it now too.

**Numbers:**

| | |
|---|---|
| New tests | 16 e2e in `test/rate-limits.e2e-spec.ts` |
| Red first | 11 of 15 failed before the code. The 4 green ones were already true: another account logs in, webhooks never get `429`, and two "this doesn't count" checks. A 16th test came later (see "Broken on purpose") |
| Cost | One Redis round trip per request: **0.125 ms** on average (5,000 hits measured) |
| Full suites | 101 unit, 408 e2e (50 files), all passing |
| Package | `@nestjs/throttler`: 252 KB, no other packages |

**Broken on purpose, twice:**
1. **Throttler counters back in memory** (the `storage:` line removed): 4 tests went red, including two API servers sharing the sign-up counter. That last test was **added** after we noticed the first version of the "two servers" test only checked the wrong-password counters, which are in Redis anyway. It would have stayed green with the bug.
2. **Wrong passwords not counted:** 6 tests went red (the IP + email limit, unknown emails, upper/lower case, the end of the window, the per-email limit, two servers).

**Surprises:**
1. **The limits broke an old test, as expected.** `checkout-concurrency` signs up 50 shoppers in one test, and sign-up is now 10 per IP per hour (every test comes from 127.0.0.1). The fix is in the test helper, not in the limit: `registerShopper()` now calls `AuthService.register()` directly. That's the same code as `POST /auth/register`, without the HTTP limit. The tests **of** sign-up still use the route. And `resetDb()` now empties every rate counter, so one test never uses up the next one's limit.
2. **`@nestjs/throttler` counts per route.** Its key is "controller + method + IP", so "300 per minute" means 300 on **each** route, not 300 in total. We kept it: one screen of the app calls several routes at once, and an attacker who hammers one route is still stopped.
3. **The default limit is per IP only, never per user.** The guide said "per user when logged in". But this guard runs **before** the login check (global guards run first), so it doesn't know the user yet. Reading the user id from the token without checking its signature would let an attacker invent a new user id for every request and never be limited. So it stays per IP. 300 per minute is generous enough for an office or a family sharing one IP.
4. **"Check, then count" lets a burst through.** The wrong-password limit reads the counter before bcrypt and adds to it after. 100 wrong passwords sent at the **same instant** would all pass the check. The per-IP route limit (50 per 15 min, counted at the very start) caps that. A perfect fix needs one atomic Redis script; not worth it here.
5. **We can't move Redis's clock.** To test "it works again after 15 minutes", the test shortens every counter's life to 1 ms (`PEXPIRE`), waits 20 ms, and tries again.

### Step 2: Login and passwords

**What we built:**
- **No timing leak:** `AuthService.login()` **always** runs bcrypt. For an unknown email, it compares with a "dummy hash": the hash of a random password nobody knows, made once when the app starts. Same work, same time, same answer.
- **Password rules** in [`src/auth/password-policy.ts`](../src/auth/password-policy.ts), one small function with no database or framework inside, so it's easy to unit test:
  - at least **8 characters** (counted as letters: 8 Arabic letters are enough);
  - at most **72 bytes** (bcrypt's limit; an Arabic letter is 2 bytes, so 36 Arabic letters);
  - not the **email**, the part of the email before `@`, or the **name** (any upper/lower case or spaces);
  - not a **common password**: a list of 220 in [`common-passwords.ts`](../src/auth/common-passwords.ts), plus "one key held down" (`aaaaaaaa`) and simple runs (`12345678`, `abcdefgh`, `98765432`).
- Refused: `400`, `code: WEAK_PASSWORD`, `data: { reason }`, where `reason` is `TOO_SHORT`, `TOO_LONG`, `SAME_AS_PERSONAL_INFO` or `COMMON_PASSWORD`. The app can show its own translated message per reason.
- The rules apply on **register**, **admin-made users** (`POST /users`), an admin **changing a password** (`PATCH /users/:id`, compared with the name and email the user will have **after** the change), and **reset**. The DTOs no longer check the length themselves (they only refuse absurd bodies over 1,000 characters): otherwise "too short" would come back as a plain validation error without the code.
- **Old users keep their passwords.** Login doesn't check the rules, so someone with an old 4-character password still logs in (tested). The seed and test helpers write users straight to the database, so they aren't checked either.
- Registering with a used email still answers `409` (decision 3, tested).

**Numbers:**

| | |
|---|---|
| Login, real email + wrong password | **74.1 ms** before, 70–78 ms after |
| Login, unknown email | **3.3 ms** before (22 times faster: easy to notice from outside), 70–73 ms after |
| Ratio unknown / real (3 runs) | 0.04 before; **1.00, 0.93, 1.00** after. The test wants 0.8 to 1.25 |
| New tests | 9 unit (the rules), 12 e2e (11 rules on the routes, 1 timing) |
| Red first | Before the code: the unit file didn't compile, and 9 of 12 e2e failed. The 3 green ones were already true (a used email gets `409`, an old short password still logs in, `PATCH` without a password works) |
| Full suites | 110 unit, 420 e2e (52 files), all passing |

**Broken on purpose, twice:**
1. **Dummy hash removed:** the timing test went red, ratio **0.04** (70.1 ms against 2.8 ms).
2. **Rules removed from `UsersService.create()`:** 6 tests went red (every register case and `POST /users`). The reset and `PATCH` tests stayed green, as they should: they call the rules from their own place.

**Surprises:**
1. **A weak password must not use up the reset link.** The rules run **inside** the reset transaction. When they throw, the transaction rolls back, and the "used" mark on the link goes with it. The test proves the user can try again with the same link and a better password.
2. **A test hit a rule we didn't expect.** "72 bytes is fine" used `'x'.repeat(72)`, which the "one key held down" rule refuses. The rules are checked in order (length first), so the test now uses a varied string. A good reminder that rules interact.
3. **The common-password list is short on purpose.** We wrote it by hand (220 entries of 8+ characters, from the top of public leaked-password lists) instead of downloading a big file. That's enough to stop the passwords scripts try first. A 10,000-entry list can replace the text later without changing any code.
4. **The dummy hash costs nothing at login, and a little at startup:** one bcrypt hash (about 70 ms) when the app starts, done in the background.
5. **The full e2e suite ran out of memory.** With 2 more test files (52 in all), Node stopped near the end of the run: `JavaScript heap out of memory`, at its default limit of about 2 GB. It came at the very end, so the memory grows slowly over the run. That fits how Jest works with `--experimental-vm-modules`: every test file loads the whole app again, and the memory isn't fully given back. With a 4 GB limit, all 52 files pass. So `npm run test:e2e` now has `--max-old-space-size=4096`. This is the **test runner** only: the real app doesn't load itself 52 times. If the suite keeps growing, the next fix is to run the files in a few separate processes instead of one.

### Step 3: Email verification

**What we built:**
- **One "one-time token" store for both kinds of email links:** the collection `one_time_tokens` ([schema](../src/auth/schemas/one-time-token.schema.ts), [`OneTimeTokensService`](../src/auth/one-time-tokens.service.ts)) with a `purpose` field: `password_reset` or `email_verification`. `issue()` makes a link (and cancels the older ones of the same purpose), `consume()` uses it in **one** database operation (unused + not expired + right purpose, then marked used). Password reset (Phase 5) moved onto it, so the old `password_resets` collection is no longer used.
- **`emailVerifiedAt`** on users: `null` until the link is clicked.
- **Register** creates the user **and** an outbox message `auth.email_verification_requested` in **one transaction** (like orders and payments): never a user without their email, never an email for a user who doesn't exist. The worker makes the link and sends "Confirm your email" itself, so the token never sits in a queue job (same reason as the reset link). The link works for 24 hours.
- **`POST /auth/verify-email { token }`** (public) sets `emailVerifiedAt`. A used, expired, unknown or wrong-purpose link answers `400 VERIFY_TOKEN_INVALID`.
- **`POST /auth/verify-email/resend`** (logged in): a new link, the old one stops working. 3 per hour per user (`429` + `Retry-After`). Already verified: `409 EMAIL_ALREADY_VERIFIED`.
- **An admin changing the email** (`PATCH /users/:id`) clears `emailVerifiedAt`. Changing only the case (`A@x.com` → `a@x.com`) is not a change.
- **Checkout** answers `403 EMAIL_NOT_VERIFIED` to an unverified user (decision 2). Browsing, the cart and login work. The check reads the database, not the access token, so verifying works **at once**, with the same token, no new login.
- **Migration** `npm run migrate:mark-users-verified`: users made before this step (they have **no** `emailVerifiedAt` field) are marked verified at their sign-up date. New users have the field (`null`), so they're never touched, and a second run changes nothing. Its logic is a small function ([`mark-existing-users-verified.ts`](../src/users/mark-existing-users-verified.ts)) so a test can run it. The seed's users are created verified.
- New setting: `EMAIL_VERIFY_URL` (default `http://localhost:3000/verify-email`), the page or app link that receives `?token=...`.

**Numbers:**

| | |
|---|---|
| New tests | 15 e2e (register, the link, resend, changing the email, checkout, the migration) |
| Red first | All 15 failed before the code (the file didn't compile; then, with only the new field and the migration function, every behaviour test failed) |
| Old tests changed | `password-reset.e2e-spec.ts`: 3 lines, the collection name. `registerShopper()` now gives a **verified** shopper (old checkout tests are about checkout, not about this) |
| First full run | 13 old tests failed in 5 files (outbox relay, payments): they count outbox rows, and every sign-up now adds one. Fixed in the helper, not in the tests (see surprise 4) |
| Full suites | 110 unit, 435 e2e (53 files), all passing |

**Broken on purpose, three times:** each break turned exactly **one** test red, the one written for it:
1. `consume()` without the `purpose` check: "a password-reset token cannot verify an email".
2. `verify()` without "the email is still the one the link was sent to": "an admin changing it ... the old link stops working".
3. Checkout without the check: "NOT check out (403 EMAIL_NOT_VERIFIED)".

**Surprises:**
1. **An old link could have verified a NEW address.** Picture this: Ahmed signs up with `ahmed@gmail.com`, then asks an admin to change it to `ahmed@work.com`, then clicks the old link. If the link only says "verify user 42", the new address is marked verified, but nobody proved they own it. So each verification link remembers the address it was **sent to**, and `verify()` only works while the user still has that address.
2. **A refused link must not be used up.** If the address changed, `verify()` throws **inside** the transaction, so the "used" mark is rolled back too (same trick as the weak password in Step 2).
3. **The old `password_resets` collection is simply left alone.** Its reset links lived 30 minutes, and MongoDB deletes expired ones by itself (TTL index). A reset link requested in the minutes before the deploy stops working: the user asks for a new one.
4. **The new outbox row broke 13 old tests.** They check things like "paying writes ONE outbox row", and the shopper's sign-up had written a second one (`auth.email_verification_requested`). The tests were right, and so was the code. The helper was describing an impossible shopper: verified, but with their "Confirm your email" message still waiting to be sent. Now a verified test shopper has no such row left, like a real one.

### Step 4: Taking access back

**What we built (decision 4 = A + C):**
- **A. 15-minute access tokens.** `JWT_ACCESS_EXPIRES` now has a default (`15m`) and a maximum (`1h`). The app **refuses to start** with a longer value, such as the old `90m`. Only `30s`/`15m`/`1h`-style values are accepted, turned into seconds for the JWT library.
- **C. A "valid after" date per user, in Redis** ([`access-revocation.service.ts`](../src/auth/access-revocation.service.ts)). The JWT strategy checks it on every logged-in request: a token issued **before** that moment gets `401`. It's set when:
  - an admin changes a user's **role** (both ways: a demoted admin and a promoted user). The app's next refresh gets a token with the new role, because refresh reads the user from the database;
  - a user is **deleted**;
  - the **password** changes (reset, or an admin setting a new one). An admin setting a password also ends every **session** (refresh token), like a reset always did; otherwise the old device would simply refresh;
  - the user presses **logout-all**.
- The key deletes itself after 1 hour (the longest a token can live). After that, every token issued before the date has expired anyway.
- New tokens carry `iatMs`: the time they were issued, in **milliseconds**.

**Numbers:**

| | |
|---|---|
| Before | A demoted admin's token kept admin powers for up to **90 minutes**; logout-all left other devices logged in until their tokens expired |
| After | **The next request** after the change gets `401` |
| Cost | One Redis read per logged-in request: **0.114 ms** on average (5,000 reads measured) |
| New tests | 10 e2e, 3 unit (the setting) |
| Red first | 6 of 10 e2e failed. The 4 green were already true: refresh already gives the **current** role, nobody else is affected, and a name change takes nothing away. "Tokens live 15 minutes" was green only because the test setup now forces `15m`; the 2 unit tests for the setting's default and maximum were red |
| Full suites | 113 unit, 445 e2e (54 files), all passing |

**Broken on purpose, twice:**
1. **The check skipped** in the JWT strategy: the same 6 tests went red.
2. **Only `iat` (seconds), no `iatMs`:** 4 tests went red: every test where a **new** token is made in the same second as the revoke (refresh after a demotion, login again after logout-all, after a reset, after a promotion).

**Surprises:**
1. **Seconds are too coarse.** JWT's standard `iat` ("issued at") is in whole seconds. "Log out everywhere" at 10:00:00.950, then log in again at 10:00:00.990: the new token says `iat = 10:00:00`, which is **before** 10:00:00.950, so it would be refused. That's why tokens now also carry `iatMs`. Tokens made before this change have no `iatMs` and fall back to `iat`; they're gone 15 minutes after the deploy.
2. **"Valid after" alone wasn't enough for a password change.** The old device's access token dies, but its **refresh** token would just get a new one. So an admin changing a password also ends the sessions (a reset already did). For a role change we keep the sessions on purpose: the user stays logged in, with the new role.
3. **Redis became a must for every logged-in request.** If Redis is down, the check can't run, and the request fails (`500`) instead of trusting the token. That's the safer choice ("fail closed"), and Step 1's rate limits already made Redis a must for **every** request. Phase 11 (production) should run Redis with a replica.
4. **Plain logout (one device)** still lets that device's access token live until it expires (at most 15 minutes). Ending one token at once would need a list of ended sessions checked on every request (option B), which we chose not to do.

### Step 5: Injection and mass assignment

**What we built:**
- **A test that checks every DTO** ([`dto-type-checks.spec.ts`](../src/common/dto-type-checks.spec.ts)). It loads every class in a `dto/` folder and fails if a field has no **type check** (`@IsString`, `@IsMongoId`, `@IsInt`...). A type check is what refuses `{ "$ne": null }`. Because it reads the decorators, it also checks DTOs added **later**.
- **A second guard at the door** ([`reject-operators.pipe.ts`](../src/common/pipes/reject-operators.pipe.ts)). It refuses any body or query **key** starting with `$`, at any depth, with `400 OPERATOR_NOT_ALLOWED` (`data.path` says where, like `email.$ne`). A `$` inside a **value** (`"my $ecret"`) is fine. Bodies nested deeper than 32 levels get `400 BODY_TOO_DEEP`.
- **Variant `options` must be text** (`@IsTextMap()`): up to 20 entries, keys without `$` or `.`, values that are short text.
- **`GET` and `PATCH /users/me`**: a user sees and edits their **own** profile, with its own small DTO (`name`, `phone`, `gender`). The service also copies only those three fields: a second wall.

**Numbers:**

| | |
|---|---|
| DTO fields checked by the new unit test | every field of every DTO; it found **14** without a type check. 12 were old image fields (any value is refused with `USE_IMAGE_IDS`, so they're allowed on purpose and listed in the test), 2 were variant `options` (fixed) |
| Bug found | `PATCH` a variant with `options: { "color": { "$ne": 1 } }` or `{ "color": 5 }` answered **500**: the SKU builder called `.trim()` on a non-text value. Now `400` |
| Injection attacks sent | 3 operators × every field of login, forgot/reset password, verify email, refresh, cart, checkout, admin user update, variant update |
| Red first | e2e: 3 of 9 injection tests and 4 of 9 mass-assignment tests (all `/users/me`); unit: the DTO scan and the pipe test |
| Already safe before this step | register can't set `role`/`emailVerifiedAt`/`_id`; computed product fields (`minPrice`, `inStock`, `hasDiscount`, `searchText`, `brandKey`) are recomputed; `PATCH` variant refuses `stock`; checkout ignores `status`, `total`, `user`, `paymentStatus`, `orderNumber` |
| Full suites | 118 unit, 463 e2e (56 files), all passing |

**Broken on purpose, three times:**
1. **Pipe removed:** 1 test red (the `$where` deep inside a body). The DTO checks alone stop every other attack, which is the point: the pipe is the **second** wall.
2. **`options` back to `@IsObject()`:** the DTO scan and the "options must be text" test went red.
3. **`MeController` registered after `UsersController`:** all 4 `/users/me` tests red, because `GET /users/me` was read as `GET /users/:id` with id `me` (admins only → 403).

**Surprises:**
1. **Query strings were never the danger.** Express 5 uses the `simple` query parser: `?status[$ne]=x` becomes a key literally named `status[$ne]`, never an object, and the whitelist drops it. Express 4's default (`extended`) did build `{ status: { $ne: 'x' } }`. A test now pins `simple`, so a switch has to be deliberate (and the pipe would still catch it).
2. **Why not Mongoose's `sanitizeFilter` (the guide's plan)?** It wraps **every** operator in a filter, our own included: `{ expiresAt: { $gt: now } }` would stop working. There are 74 places in our code that use operators on purpose, and each would need `mongoose.trusted(...)`. Refusing `$` keys at the door protects the same queries in one place, and doesn't touch the code that's already right.
3. **Decision 5 kept:** unknown fields are still dropped silently (no `forbidNonWhitelisted`). The `$` keys are the exception: they're refused, because no honest app ever sends one.

### Step 6: Ownership everywhere

**What we built:**
- **Every route, classified** ([`route-access.e2e-spec.ts`](../test/route-access.e2e-spec.ts)). The test reads every controller of the running app and its guards, then sorts each route into `public`, `guest-or-user` (the cart), `user` or `admin`. It compares that with a written list of all **74** routes. A new route, a removed one, or one whose access changed fails the test until someone updates the list **on purpose**. Then it **calls** every route:
  - without a login: every `user` and `admin` route must answer `401`;
  - as a shopper: every `admin` route must answer `403`;
  - the `public` routes must not answer `401`/`403`.

  Two more rules: everything under `/admin` must be admin-only, whatever the list says; and `@Roles` without the guards that enforce it counts as broken.
- **The ownership matrix** ([`ownership-matrix.e2e-spec.ts`](../test/ownership-matrix.e2e-spec.ts)). Shopper B tries 7 actions on shopper A's address and order (change, delete, make default, read, cancel, pay, check out with A's address): all `404`. B's lists (addresses, orders, cart, sessions) never contain A's things. An **admin** using the customer routes is a customer too (`404` on someone else's order). And after all that, A's things are unchanged. Uploads aren't in the matrix: they're admin-only, so they have no per-user owner.
- **Decision 7 (new, the user's choice): the admin catalog reads are admins-only.** `GET /products`, `/products/:id`, `/categories`, `/categories/tree`, `/categories/:id`, `/attributes` and `/attributes/:id` now answer `403` to shoppers. Shoppers use `/store/...`.

**Numbers:**

| | |
|---|---|
| Routes classified | 74: 12 public, 5 guest-or-user, 17 user, 40 admin (after decision 7) |
| Behaviour checks | about 130 requests per run (every protected route without a login, every admin route as a shopper, every public route) |
| Gaps found by the list | **1**: any logged-in shopper could read the admin catalog, including **draft and archived products** (`GET /products?status=draft`) with admin-only fields. Phase 2 noted this and built `/store`, but never closed the old routes |
| Ownership | already right everywhere (Phases 3 and 7): all 4 matrix tests green at once |
| Full suites | 118 unit, 474 e2e (58 files), all passing |

**Broken on purpose:**
1. **Owner removed from the order query** (`scope()` in the orders service): 3 of 4 matrix tests red.
2. **`@Roles(Admin)` removed from the reports controller:** at first, **only** the list test went red. The route was then counted as a `user` route, so the "shopper gets 403" check skipped it. That's why we added the `/admin` rule; with it, 2 tests go red.

**Surprises:**
1. **Most of this step was already true.** The tests mostly pin today's behaviour, so the next route can't quietly break it. The value is in the **next** change, not this one.
2. **The draft leak hid in plain sight**: those routes had guards, so they looked protected. They were protected from guests, not from the wrong **role**. That's BFLA (OWASP API5).

**Flutter:** if any shopper screen calls `/products`, `/categories` or `/attributes`, switch it to `/store/products`, `/store/products/:slug` and `/store/categories/tree`. The admin dashboard is unchanged.

### Step 7: The audit log

**What we built:**
- **`audit_logs`** ([`src/audit/`](../src/audit)): one line per admin change, `{ action, actor: { userId, role, ip }, target: { kind, id }, changes, requestId, createdAt }`. The guide called the time `at`; it's `createdAt`, so the Phase 6 cursor paging works as-is.
- **Written inside the change's own transaction**, with explicit `audit.record(...)` calls (they know the **before** values):

  | Action | Target | `changes` |
  |---|---|---|
  | `product.create` / `product.update` / `product.delete` / `product.archive` | product | name, slug, status, variants / `{ field: { from, to } }` |
  | `variant.create` / `variant.update` / `variant.delete` | variant | sku, price, stock / `{ from, to }` (price, discount, isActive...) |
  | `inventory.adjust` | variant | `stock: { from, to }`, quantity, type, reason |
  | `category.create` / `category.update` / `category.delete` | category | name, slug, parent / `{ from, to }` |
  | `user.create` / `user.update` / `user.delete` | user | email, name, role / `{ from, to }`, `password: "changed"` |
  | `order.status` | order (its number) | `status: { from, to }`, reason. Admin changes and admin cancels only |
  | `order.refund` | order | status, `paymentStatus: { paid → refund_pending }`, amount, reason |
  | `upload.cleanup` | `uploads/cleanup` | the run's counts (admin's POST, or `system` from the nightly job) |

- **Only what really changed** is listed: a value sent again unchanged isn't a change. Derived fields (`searchText`, `brandKey`) aren't listed; they follow name and brand.
- **The actor comes from the verified token**, through a small per-request context ([`request-context.ts`](../src/common/request-context.ts), Node's `AsyncLocalStorage`): services don't need `req`, and nothing in the body can change it. Each request also gets an **`X-Request-Id`**: the client's own if it's short and plain, else a new UUID. It's sent back in the answer and saved in the line, so "it failed at 10:02" can be matched to the line.
- **Secrets never:** `password`, `newPassword`, `token`, `refreshToken`, `accessToken`, `tokenHash` become the word `"changed"`, at any depth, whatever a service passes.
- **Append-only:** `GET /admin/audit` is the only route (admins). Filters: `targetKind`, `targetId`, `actor`; newest first; `after` + `limit` cursor paging. No route and no code updates or deletes a line; the TTL index deletes them after **1 year** (decision 6).
- **Not logged:** shopper actions (sign-up, cart, checkout, their own cancel, `PATCH /users/me`) and attributes (not in the guide's list; easy to add the same way).

**Numbers:**

| | |
|---|---|
| New tests | 18 e2e, 5 unit (the changes helper) |
| Red first | the test file couldn't even load (no audit module) |
| Admin writes now logged | 17 actions in 6 services |
| Full suites | 123 unit, 492 e2e (59 files), all passing |

**Broken on purpose, three times:**
1. **The line written outside the transaction** (`session` not passed): the rollback test went red. A later step fails, the change rolls back, but the line stays and describes a change that never happened.
2. **The actor not read from the token:** 2 tests red (the price line, and the "filter by admin" search).
3. **`password` taken off the secret list:** the e2e test and the unit test went red.

**Surprises:**
1. **"Same transaction" works in both directions, and each needs its own test.** The line can't be written → the change rolls back (we replace `AuditService` with one that fails). The change fails **after** the line was written → the line rolls back too (we make the product summary fail). Only the second one catches a forgotten `session`.
2. **Two admin writes had no transaction at all**: an admin's order status change (not cancel), and creating, changing or deleting a user. They now have one, to carry their line.
3. **After a card payment, an order is `pending`, not `confirmed`**: the admin confirms it. My first refund test assumed otherwise; the test was wrong, not the code.
4. **The cleanup has no transaction** (files on storage can't roll back), so its line is written after the run, describing what happened.
5. **The full suite found a crash my own tests missed:** removing a category's image (`imageId: null`) answered `500`, "Maximum call stack size exceeded". The old value was a Mongoose **sub-document**, and the secret filter walked into it, then into the database client inside it, forever. Now Mongoose values are turned into plain data first, and only plain objects are walked. A unit test reproduces it with a real sub-document.

### Step 8: Secrets

**What we built:**
- **Key ids.** Every access token's header now says which secret signed it: `kid`, the first 8 characters of the secret's SHA-256 ([`jwt-keys.ts`](../src/auth/jwt-keys.ts)). A hash, so it gives nothing away. The JWT strategy picks the secret from the `kid`: the current one, or `JWT_ACCESS_SECRET_PREVIOUS` during a rotation. An unknown `kid` → `401`. A token without `kid` (made before this deploy) is checked with the current secret; those are gone 15 minutes after the deploy.
- **The algorithm is pinned** to `HS256`, for signing and for checking. A token can't choose its own (`"alg": "none"`, or `HS512`).
- **Production refuses public secrets** (the app doesn't start, and says why):
  - `JWT_ACCESS_SECRET` copied from `.env.example` (anything containing `change-me`);
  - `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` = `minioadmin`;
  - `PAYMENT_PROVIDER=fake` (or unset): the fake provider's webhook secret is in this repo, so anyone could send "this order is paid".
- **A unit test fails if any `.env*` file other than `.env.example` is tracked by git** (`git add -f` would get past `.gitignore`).

**How to rotate the key (nobody gets logged out):**
1. Copy the current `JWT_ACCESS_SECRET` into `JWT_ACCESS_SECRET_PREVIOUS`.
2. Set a new `JWT_ACCESS_SECRET` (for example `openssl rand -base64 48`). Deploy.
3. Wait 15 minutes (one token lifetime): every token signed with the old secret has expired.
4. Remove `JWT_ACCESS_SECRET_PREVIOUS`. Deploy.

If the old secret **leaked**, skip the wait: deploy the new secret without `_PREVIOUS`. Everybody's app gets one `401`, refreshes, and carries on (refresh tokens aren't JWTs, so they don't depend on this secret).

**The history scan:** all **137** commits, every added line, for the usual key shapes (live payment keys, `whsec_`, AWS `AKIA...`, private keys, database URLs with a password, GitHub/Slack/Google tokens, real-looking JWTs), every `*_SECRET` / `*_KEY` / `*_PASSWORD` / `*_TOKEN` with a value, and every `.env*` file ever added. Found: only examples and test values (`change-me-...`, `minioadmin`, `sk_test_123`, `whsec_1...`, `Admin12345` for the local seed, which refuses to run in production). The only `.env*` file ever committed is `.env.example`. **`gitleaks` was not run**: it isn't installed, and installing it means downloading a program, which needs the user's OK. Phase 10 (CI) is the right place to run it on every push.

**Numbers:**

| | |
|---|---|
| New tests | 6 e2e (keys), 7 unit (production secrets, rotation setting), 1 unit (no `.env` in git) |
| Red first | the e2e file couldn't load (no `jwt-keys`); 4 of the new unit tests failed; the git test was green at once (nothing to fix) |
| Full suites | 131 unit, 498 e2e (60 files), all passing. The built app starts with the developer's `.env` (once `JWT_ACCESS_EXPIRES` is at most 1h, see Step 4) |

**Broken on purpose, three times:**
1. **Algorithm not pinned:** the `HS512` token was accepted (1 red). (`"alg": "none"` was still refused: the library refuses unsigned tokens when it has a secret. Pinning is the second wall, and the only one for `HS512`.)
2. **Previous key ignored:** the "rotation logs nobody out" test went red.
3. **Example secret allowed in production:** its unit test went red.

**Surprises:**
1. **Joi listed "fake" twice** (once as "must be one of paymob, xpay", once with our message). The rule is now split in two, production and the rest, with one clear message each.
2. **The key id is only a hint.** It's read **before** the signature is checked, so it can be anything. That's fine: it only picks which secret to try, and a wrong pick fails the signature check. The test sends a token signed with the previous secret but labelled with the current `kid`: `401`.

### Step 9: The OWASP API Security Top 10 (2023)

Each row points at the tests that prove the answer. "Gap" = what the check found, fixed in this step unless it says otherwise.

| # | Risk | Our answer, with evidence | Gap found |
|---|---|---|---|
| API1 | Object level authorization (someone else's thing) | Every customer query has the owner in it (`orders.service.ts` `scope()`, `addresses.service.ts` `findOwned`). Tests: `ownership-matrix`, `orders`, `addresses`, `checkout` (someone else's address), `revoke-access` | none |
| API2 | Authentication | Rate limits and login-failure counters (`rate-limits`), constant-time login (`login-timing`), password rules (`passwords`), refresh-token rotation and reuse detection (`sessions`), email verification (`email-verification`), access taken back (`revoke-access`), key rotation and pinned algorithm (`jwt-keys`) | none left |
| API3 | Object property level authorization (fields) | Each endpoint has its own DTO + `whitelist` (`mass-assignment`, `injection`, `dto-type-checks.spec`); `password` is `select: false` and removed from every JSON (`user.schema.ts`); computed product fields are recomputed (`mass-assignment`); audit lines never hold secrets (`audit-log`, `audit-changes.spec`) | none |
| API4 | Unrestricted resource consumption | Rate limits on every route (`rate-limits`); **every list is capped at 100 rows** (`resource-limits`); cart: 50 lines × 99 units; uploads: size and pixel limits (`uploads`, `image-job`); bodies nested deeper than 32 levels refused (`reject-operators.pipe.spec`) | **Yes:** `/store/products?limit=1000000` (public, no login) loaded the whole catalog. 6 lists had no maximum. Now `400` above 100 |
| API5 | Function level authorization | All 74 routes classified and called (`route-access`); everything under `/admin` is admin-only | **Yes (Step 6):** shoppers could read the admin catalog, drafts included. Fixed (decision 7) |
| API6 | Sensitive business flows | Checkout needs a verified email (`email-verification`); stock moves atomically, no overselling (`checkout-concurrency`); unpaid card orders give their stock back (`payment-deadline`); **decision 8:** 10 orders/hour and 3 open cash-on-delivery orders per account (`checkout-limits`); sign-up 10/hour per IP (`rate-limits`) | **Yes:** one account could reserve all the stock with free cash-on-delivery orders. Fixed (decision 8). Still open: many accounts from many IPs (a botnet). That needs a CAPTCHA or phone verification, a product decision for later |
| API7 | Server-side request forgery | The server never fetches a URL a user chose: images are uploaded to storage by the app directly (Phase 7, `old-image-links`: URLs refused); the only outgoing calls go to the payment provider's fixed base URL from settings (`paymob.provider.ts`, `xpay.provider.ts`) | none |
| API8 | Security misconfiguration | helmet headers and no `X-Powered-By` (`security-defaults`), CORS allow-list (`cors`), `TRUST_PROXY` (`trust-proxy`), crashes logged and never shown (`security-defaults`), Swagger off in production (`main.ts`), production refuses example secrets and the fake payment provider (`env.validation.spec`), no `.env` in git (`secrets-in-git.spec`) | **Yes (Step 8):** the fake payment provider was allowed in production. Fixed |
| API9 | Improper inventory | The route list is the inventory: a new or removed route fails `route-access` until someone decides who may call it. Old app versions: the `page` paging and old image fields still answer, on purpose (`storefront-cursor`, `old-image-links`) | none |
| API10 | Unsafe consumption of APIs | Webhooks are trusted only with a valid signature (`payment-webhooks`) and checked against our own amount and currency (`payment-webhooks`, `payment-processing`); a missing webhook is caught by asking the provider (`payment-reconciliation`); a refund is "refunded" only when the provider confirms it, and a provider that doesn't answer gives `502`, never a crash (`payment-refunds`) | none |

**Numbers:**

| | |
|---|---|
| New tests | 8 e2e (`checkout-limits` 6, `resource-limits` 2) |
| Red first | `resource-limits`: 6 of 8 lists answered `200` to `?limit=1000000`. `checkout-limits`: 3 of 6 red (the 3 green were already true: card orders, other accounts, failed checkouts) |
| Full suites | 131 unit, 506 e2e (62 files), all passing |

**Broken on purpose, three times:**
1. **Open-orders cap removed:** 2 tests red.
2. **Every checkout attempt counted** (instead of placed orders only): 3 red, including "failed checkouts are not counted": a shopper fixing a changed total 10 times would have been locked out for an hour.
3. **The public list's `@Max(100)` removed:** `resource-limits` red.

**Surprises:**
1. **Reading the list found 2 real gaps in an afternoon** (list sizes, unlimited cash-on-delivery orders), both in the "boring" rows. The famous risks (injection, IDOR) were already covered by Phases 1–7.
2. **The limit counts placed orders, not attempts.** Counting attempts is simpler, but punishes honest shoppers whose cart changed. That's why the counter is read before and written only after a commit (so it's a soft limit: two checkouts at the very same moment can both pass).
3. **One older test hit the new cap:** `query-count` placed 5 cash-on-delivery orders with one shopper. It now marks each one delivered after placing it, like real past orders (the test is about database questions, not limits).
4. **Flutter:** `?limit=` above 100 now answers `400`. And cash-on-delivery checkout can answer `409 TOO_MANY_OPEN_ORDERS` (`data: { open, max }`) or `429` with `Retry-After`.

