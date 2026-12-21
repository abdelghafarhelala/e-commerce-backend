# Phase 11: Production readiness (from "works on my Mac" to "runs on a server")

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 10](./phase-10-testing.md) merged.

This guide is written for someone **learning** backend. Every new word is explained the first time it appears, and there is a **word list** right below. If a sentence still doesn't make sense, that's a bug in this guide: ask, and we fix the guide.

Until now the app has only ever run on your Mac, started by you, watched by you. In production nobody is watching. The app runs on a computer you can't see, it gets restarted without warning, two copies of it may run at once, and when something breaks at 3 a.m. the only thing you will have is what the app wrote down. This phase is about making the app **ready for that life**: it explains itself (logs, health, errors), it can be built and started the same way everywhere (Docker, CI), and it behaves well when it is stopped, updated, or copied.

---

## Words you will meet (read this first)

| Word | What it means, in plain words |
|---|---|
| **Production** ("prod") | The real app, used by real shoppers, with real money. Mistakes here cost money and trust. |
| **Environment** / **stage** | One complete copy of the app with its own database and settings. We will have three: **development** (your Mac), **staging** (a copy on a server, for trying things before shoppers see them), **production**. |
| **Log** | A line the app writes about what it is doing ("order 123 paid"). The diary of the app. |
| **Structured log** / **JSON log** | A log line written as JSON (`{"level":"error","orderId":"123","msg":"payment failed"}`) instead of a sentence. A computer can search and filter it: "all errors for order 123". |
| **Log level** | How important a line is: `debug` < `info` < `warn` < `error` < `fatal`. Production usually keeps `info` and above. |
| **Request ID** / **correlation ID** | A unique id given to each request (we already make one, `X-Request-Id`, since Phase 8). If every log line of that request carries it, you can pull out "everything that happened during this one request". |
| **Health check** | An address (`/health`) that answers "am I OK?". The server platform calls it every few seconds. |
| **Liveness** | "Is the process alive at all?" If not, the platform **restarts** it. |
| **Readiness** | "Can it serve requests right now?" (database reachable, not shutting down). If not, the platform **stops sending it traffic**, but does not restart it. |
| **Error tracking** (Sentry) | A service that collects every crash with its stack trace, groups the same crash together, and emails you. Better than searching logs for "error". |
| **Stack trace** | The list of functions that were running when the error happened, with file names and line numbers. Gold for us, also gold for an attacker: never sent to the client. |
| **Container** | A box that holds the app **and everything it needs** (Node, the `node_modules`, the built code), so it runs the same on any computer. Docker makes and runs containers. |
| **Image** | The recipe-made, frozen box, ready to start. A container is a running image. |
| **Dockerfile** | The recipe that builds the image. |
| **Multi-stage build** | A Dockerfile with two parts: a big "workshop" stage that has the compiler and dev tools to build the app, and a small final stage that copies in **only** the finished result. Smaller image, fewer things to attack. |
| **Non-root user** | Inside the container the app runs as a normal user, not as the all-powerful `root`. If someone breaks in through a bug, they get less power. |
| **CI** (continuous integration) | A robot (GitHub Actions) that runs lint, tests and build on **every** push and PR, on a clean computer. "It passes on my Mac" stops being the only proof. |
| **API version** | A number in the address (`/v1/products`). When we must change an endpoint in a way that breaks old apps, we add `/v2` and keep `/v1` working until the old apps are gone. |
| **Breaking change** | A change that makes an old client fail: removing a field, renaming an endpoint, changing a type. Adding a new optional field is **not** breaking. |
| **Deploy** | Putting a new version of the app on the server and starting it. |
| **Graceful shutdown** | When asked to stop (a deploy, a restart), the app first stops taking new work, **finishes** what it already started (requests, jobs), then exits. Like a shop that locks the door at closing time but still serves the people inside. |
| **SIGTERM** | The polite "please stop" signal the server sends to a process. After a timeout (often 10–30 s) comes `SIGKILL`: stop **now**, no questions. |
| **Horizontal scaling** | Running **several copies** (instances) of the app behind one address, to handle more shoppers or survive one copy crashing. The opposite, "vertical", is buying a bigger computer. |
| **Load balancer** | The thing in front of the copies that sends each request to one of them. |
| **Stateless** | An instance that keeps nothing important in its own memory: everything shared lives in MongoDB or Redis. Any copy can answer any request. Needed for horizontal scaling. |
| **Secret** | A setting that must stay private (database password, JWT key, Paymob key). Never in Git, never in the image, never in a log. |

---

## Why this phase exists

Here is what the project has **today** (measured on `master` after Phase 10, before writing this guide):

| Topic | Today |
|---|---|
| Logs | Nest's built-in logger: coloured **text** lines, made for a human at a terminal. 12 files write logs. `seed.ts`, `migrate.ts` and `migration-runner.ts` use `console.log` (fine: run by hand) |
| Request ID | **Made** for every request (`X-Request-Id`, Phase 8) and saved in the audit log, but **not** in any log line |
| A log line per request | None: you can't see which requests came in, how long they took, or what they answered |
| Health check | **None** (`/health` doesn't exist) |
| Stack traces to the client | **Never** (Phase 1's `AllExceptionsFilter` sends "Internal server error"; the stack goes to the server log only). Good. But nobody is told when a 500 happens |
| Error tracking | None |
| Dockerfile | **None**. `docker-compose.yml` runs only the services the app needs (MongoDB, Redis, Mailpit, MinIO), not the app |
| CI | **None** (`.github/` doesn't exist). Lint and the 826 tests run only when someone remembers |
| API versioning | **None**: 92 endpoints at `/products`, `/cart`, … with no version |
| Graceful shutdown | **Partly**: `enableShutdownHooks()` in `main.ts` and `worker.ts`; the queues and the cache close on shutdown (Phase 5). Never tested: does a request that is half done when `SIGTERM` arrives still get its answer? |
| State kept in memory | **None found** in the app's services: rate limits (Phase 8), cache (Phase 6), schedules (Phase 5, BullMQ job schedulers) and logins (JWT + revocations in Redis) already live in Redis or MongoDB. Never tested with two copies running |
| Environments | Development and test only. Settings checked at start by `src/config/env.validation.ts` (Joi), with production rules already there (for example: no fake payments in production) |
| Node.js | Your Mac runs Node 26; the project doesn't say which version it needs |

What this tells us:

1. **The app can't explain itself yet.** Text logs without the request id mean that when a shopper says "my checkout failed at 10:02", we can't find their lines among thousands.
2. **Nothing tells a server whether the app is OK.** Without `/health`, a platform can't know that the app lost its database, and keeps sending it shoppers.
3. **There is no single, repeatable way to build and start it.** "Install Node, run `npm ci`, build, set 40 settings, start" is a recipe for "it works on my Mac". A Docker image is the same box everywhere.
4. **Nothing checks a PR before you merge it.** Phase 10 made a great test suite; CI makes it run by itself.
5. **The Flutter app talks to unversioned addresses.** The first time we must change an endpoint in a breaking way, every installed app breaks at once (phones don't all update the same day).
6. **The good news:** a lot of earlier work pays off here. Rate limits, cache and schedules are already in Redis, the request id exists, the shutdown hooks exist, the settings are validated. So most steps are "connect it, then **prove** it with a test", not "build it".

---

## How the pieces fit

```
                 ┌──────────── CI (GitHub Actions) ───────────┐
  git push  ───► │ lint → unit tests → e2e tests → build image │ ──► image
                 └─────────────────────────────────────────────┘

                       shoppers (Flutter app)
                               │  https://api.../v1/...
                         ┌─────▼─────┐
                         │   load    │  asks each copy: GET /health/ready
                         │ balancer  │
                         └──┬─────┬──┘
                  ┌─────────▼┐   ┌▼─────────┐      ┌──────────┐
                  │  api #1  │   │  api #2  │      │  worker  │  (same image,
                  └──┬───┬───┘   └──┬───┬───┘      └──┬───┬───┘   APP_ROLE=worker)
                     │   │          │   │             │   │
               ┌─────▼───┴──────────▼───┴─────────────▼┐  │
               │  MongoDB (Atlas)     Redis    files   │  │
               └────────────────────────────────────────┘  │
     every log line (JSON, with requestId) ──► log viewer   │
     every crash ──► Sentry ◄────────────────────────────────┘
```

---

## The steps

```
Step 0   Structured JSON logs, with the request id on every line, and one line per request
Step 1   Health checks: /health/live and /health/ready (MongoDB, Redis)
Step 2   Errors: prove no stack trace leaks; send crashes to Sentry (only when it's set up)
Step 3   API versioning: /v1/..., without breaking today's app, webhooks and health stay where they are
Step 4   Graceful shutdown, proven: a request in progress still gets its answer
Step 5   Two copies at once: prove the app is stateless (rate limits, cache, schedules)
Step 6   The Dockerfile: multi-stage, non-root, small; one image for api and worker
Step 7   CI: GitHub Actions runs lint, tests and the image build on every PR
Step 8   Environments and the first deploy: staging, with migrations run before the new version starts
```

Each step is one commit, test first where a test makes sense (Steps 6–8 are checked by running them, not by Jest).

---

## Step 0: Logs a computer can read

### The problem

Today a crash is logged like this:

```
[Nest] 4123  - 12/21/2026, 10:02:13 AM   ERROR [AllExceptionsFilter] POST /orders/checkout: Cannot read properties of undefined
```

Nice for your eyes at a terminal. On a server with 4 copies and 50 requests a second, it's a needle in a haystack: which shopper? which request? what happened just before, in the same request?

### The idea

- Use **`nestjs-pino`** (Pino is a very fast JSON logger; this package plugs it into Nest so `new Logger(...)` in our 12 files keeps working, unchanged).
- Every line is one JSON object: time, level, message, **`requestId`**, and for request lines the method, path, status code and how long it took.
- The request id comes from our existing `X-Request-Id` middleware (Phase 8), so the id in the logs, in the audit log and in the answer's header is **the same**.
- **One line per request** when it finishes: `{"req":{"method":"POST","url":"/orders/checkout"},"res":{"statusCode":201},"responseTime":84,"requestId":"…"}`.
- **Redaction:** some things must never be written down. The `Authorization` header, cookies, passwords, reset and verify tokens in query strings, card data. Pino can replace them with `[Redacted]` before the line is written.
- In development, lines are printed **pretty** (`pino-pretty`) so they stay readable for you; in production, plain JSON.
- The worker (`worker.ts`) logs the same way, with the **job id** instead of a request id.

### Tests first

- An e2e test catches the log lines of one request (Pino can write to a stream the test reads) and checks that every line has the same `requestId` as the answer's `X-Request-Id` header.
- A request with `Authorization: Bearer …` and `?token=…`: the logged line doesn't contain the token. Watch it fail first (before redaction is set up, the token is there).
- A 500: the log line has the stack trace; the answer doesn't (already true, now proven together).

---

## Step 1: Health checks

### The problem

A server platform needs to ask the app "are you OK?". Today the only way to find out is to call a real endpoint and hope.

### The idea: two questions, two addresses

| Address | Question | Checks | If "no" |
|---|---|---|---|
| `GET /health/live` | Is the process alive? | Nothing outside: if the app can answer at all, yes | The platform **restarts** the app |
| `GET /health/ready` | Can it serve shoppers right now? | MongoDB answers a `ping`, Redis answers a `PING` (each with a short time limit), and the app is not shutting down | The platform **stops sending traffic** to this copy until it says yes again |

Why two? If MongoDB is down for a minute, restarting our app doesn't help (it's not our app's fault), and restarting **all** copies at once makes things worse. So "database down" must make the app **not ready**, never **not alive**. This is a classic production mistake.

We use **`@nestjs/terminus`** (Nest's health-check kit). The answers:

```json
200 {"status":"ok","info":{"mongodb":{"status":"up"},"redis":{"status":"up"}}}
503 {"status":"error","error":{"redis":{"status":"down","message":"timeout"}}}
```

Rules:
- No login needed (the platform has no account), no rate limit, never cached.
- They tell **nothing** secret: no versions, no host names, no connection strings.
- MinIO (files) is **not** in readiness: without it only uploads fail, and shoppers can still browse and buy. A copy that is not ready serves nobody, so only check what **everything** needs.

### Tests first

- `/health/live` → 200, even with Redis stopped.
- `/health/ready` → 200; then with a fake Redis that never answers → 503 within the time limit (not after 30 s).
- Neither needs a token, and neither appears in the rate limit counters.

---

## Step 2: Errors that tell us, not the attacker

### What's already right

Since Phase 1, `AllExceptionsFilter` answers a crash with only `{"statusCode":500,"message":"Internal server error"}`. The stack trace goes to the server log. Phase 8 removed the query string from that log line (it can hold a reset token).

### What's missing

1. **Proof.** A test that makes the app crash on purpose and checks the answer has no stack, no file paths, no MongoDB message (a duplicate-key message would show the index and the value).
2. **Someone must be told.** Today a 500 is written to a log nobody reads. **Sentry** collects each crash with its stack trace, the request id, the route and the logged-in user's **id** (never their email or password), groups the same crash together ("this happened 47 times since 10:00"), and sends an email.

### The idea

- `@sentry/nestjs`, turned on **only** when the setting `SENTRY_DSN` is set (the address of your Sentry project). Not set → it does nothing: tests, your Mac, and anyone without an account are unaffected.
- Only real crashes (500s) are sent. A 400 or a 404 is the shopper's mistake, not a bug, and would drown the real ones.
- Before sending, the same redaction as the logs: no `Authorization` header, no cookies, no passwords, no tokens.
- The worker sends failed jobs (the last retry) too: a job that keeps failing is a bug nobody sees today, except in the queue dashboard.

### Tests first

- A test-only route that throws (it exists only when `NODE_ENV=test`) → the answer is exactly `{"statusCode":500,"message":"Internal server error","data":null}` with no stack.
- With a fake Sentry "transport" (the part that sends; Sentry lets you replace it), a 500 produces **one** event with the request id and no `Authorization` header; a 404 produces none.

---

## Step 3: API versioning

### The problem

The Flutter app calls `/products`. Suppose next year we must change what `/products` returns in a breaking way. Phones update when their owners feel like it: for weeks, old and new apps are used at the same time. Without versions, we can't serve both.

### The idea

- Nest's built-in **URI versioning**: every endpoint lives at `/v1/...`. A future breaking change gets `/v2/...` for that endpoint only, and `/v1` keeps working until no old app uses it.
- **Today's addresses keep working** during a transition (decision 3): the app answers both `/products` and `/v1/products`, and the old one adds a header `Deprecation: true` so we can count in the logs who still uses it. When the Flutter app has moved, a later change removes the old addresses.
- **Some addresses must NOT move**, because something outside us has them written down:
  - **Payment webhooks** (`/payments/webhooks/:provider`): the address is saved in the Paymob and XPay dashboards. Change it and every payment stays "pending".
  - **Health checks**: saved in the server platform's settings.
  These are marked "version neutral" (Nest's `VERSION_NEUTRAL`): they answer at their current address, with no version.
- The links in emails already sitting in people's inboxes are **not** affected: they open a page of the app (`EMAIL_VERIFY_URL`, `PASSWORD_RESET_URL`), and that page then calls the API. The app's page will call the new address.
- Swagger (`/docs`) shows the `/v1` addresses.

### Tests first

- `GET /v1/store/products` → 200, same body as `GET /store/products`, and the old address has the `Deprecation` header.
- A signed webhook to the **old** webhook address still marks the payment paid.
- `/health/live` and `/health/ready` answer at their unversioned addresses, and not at `/v1/health/...`.
- The e2e helpers learn the prefix in one place, so the 600 existing tests run against `/v1` with a one-line change (and one test file keeps checking the old addresses).

---

## Step 4: Graceful shutdown, proven

### What's already there

`app.enableShutdownHooks()` (Phase 5): on `SIGTERM`, Nest calls every module's shutdown code. The queue workers stop taking new jobs and finish the running ones; Redis connections close.

### What we don't know

Nobody has tested the order of events. During a deploy, the platform sends `SIGTERM` to the old copy while shoppers are still in the middle of requests. What we want:

```
SIGTERM arrives
 1. /health/ready answers 503 at once          → the load balancer stops sending new shoppers
 2. wait a few seconds (the "drain delay")      → requests already on their way still arrive
 3. stop accepting connections; FINISH the requests in progress (a checkout half done gets its answer)
 4. workers finish their current job; no new job starts
 5. close MongoDB and Redis
 6. exit with code 0, before the platform's SIGKILL deadline (we aim for under 25 s)
```

Step 3 matters most: a checkout cut in half is the bad case. Thanks to MongoDB transactions (Phase 3), a cut checkout doesn't corrupt data, but the shopper gets an error and may pay twice if their app retries without the idempotency key (Phase 4). So we finish it.

### Tests first

- An e2e test starts a slow request (a test-only route that waits on a "gate" promise, the trick from Phase 10, Step 3), calls the app's shutdown, and checks: readiness says 503 at once, the slow request **still gets its 200** when the gate opens, a new request after that is refused, and the app finishes.
- A worker test: a job in progress when shutdown starts completes; it isn't run twice.
- A shutdown that takes too long (a job stuck forever) still ends at the deadline, with a log line that says what was still running.

---

## Step 5: Two copies at once

### The idea

To run two copies, each must be **stateless**: anything one copy remembers, the other must see too. We looked (see "Today"): rate limits, cache, schedules and logins already live in Redis or MongoDB. That was a design choice in Phases 5, 6 and 8. Now we **prove** it, the way a skeptic would, with two app instances in one test, sharing one MongoDB and Redis:

| What | The test | Breaks if it were in memory |
|---|---|---|
| Rate limits | 5 wrong logins on copy A + 1 on copy B → B answers 429 | Each copy would allow 5: an attacker spreads attempts |
| Cache | Copy A shows a product (cached); admin changes the price **through copy B**; copy A shows the **new** price | A would show the old price for 10 minutes |
| Logout | Log out on A; the same token on B → 401 | B wouldn't know the token was revoked |
| Schedules | Both copies start; the outbox relay schedule exists **once** in Redis, not twice | Every job would run twice: two emails per order |
| Idempotency keys | The same checkout with the same `Idempotency-Key`, sent to A and B at the same moment → **one** order | Two orders, two charges |
| Uploads | Ask for an upload link on A, confirm it on B | Works: the state is in MongoDB |

If any of these fail, that's a real bug found before production: fix it, then it's a test that keeps it fixed.

---

## Step 6: The Dockerfile

### The idea

One recipe, two stages:

```dockerfile
# Stage 1: the workshop (has the compiler and all dev packages)
FROM node:26-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci                      # exact versions from package-lock.json
COPY . .
RUN npm run build && npm prune --omit=dev   # keep only what production needs

# Stage 2: the shop window (only the finished result)
FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./
USER node                        # not root
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://localhost:3000/health/live || exit 1
CMD ["node", "dist/main"]        # the worker: same image, CMD ["node", "dist/worker"]
```

(The real one is decided while building; the Node version is decision 6.)

Rules:
- **`.dockerignore`** keeps out `.env` and every `.env.*`, `node_modules`, `coverage`, `reports`, `.git`, `test`. Secrets come from the platform's settings at **start**, never baked into the image (anyone who gets the image would get them).
- **`npm ci`**, not `npm install`: exactly the versions in `package-lock.json`.
- `CMD ["node", ...]`, not `npm start`: then `SIGTERM` reaches **our** process (npm doesn't always pass it on, and Step 4 would silently not work in Docker).
- The project says which Node it needs (`"engines"` in `package.json`, and an `.nvmrc`), the same version in the image and in CI.
- One image, two roles: the api and the worker are started from the **same** image with a different command, so they can never be different versions by accident.
- `npm run migrate` and `npm run migrate:status` work inside the image too (they'll run before each deploy, Step 8).

### Checks (by running, not Jest)

- The image builds; its size is written down (goal: under 250 MB; the `node_modules` folder alone is 429 MB on your Mac today, with dev packages).
- `docker run` as `node`, not `root` (`whoami` inside).
- `docker run` with the Docker MongoDB and Redis: `/health/ready` → 200; `docker stop` → exits with code 0 within the time limit (Step 4, now for real).
- No `.env` file inside the image (`docker run … ls -a`).

---

## Step 7: CI

### The idea

`.github/workflows/ci.yml` runs on every push to a PR, on GitHub's computers:

```
lint ─► unit tests ─► e2e tests (with MongoDB, Redis, MinIO as "service containers") ─► build ─► docker build
```

- **Service containers**: GitHub starts MongoDB, Redis and MinIO next to the tests, like our `docker-compose.yml`. MongoDB needs to be a replica set (for transactions): the workflow starts it with `--replSet` and initializes it, like our compose health check does.
- The tests read their settings from the workflow file (test-only values, like the test database name). **No real secret** is needed to run the tests: the payment provider and email are fakes in tests (Phase 10's rule).
- `npm ci` with a cache, so a run doesn't download 429 MB each time.
- The PR shows a green tick or a red cross. On GitHub you can then require the tick before merging (a "branch protection rule", a setting you turn on yourself on GitHub).
- Optional (decision 4): **gitleaks**, a scan for secrets accidentally committed (left over from Phase 8).
- Not in CI: mutation testing (by hand, Phase 10) and the 5-run flaky hunt.

### Checks

- A PR with this workflow shows every job green.
- Push a commit to a scratch branch with a lint error: CI goes red. Remove it.
- The time of a full CI run is written down.

---

## Step 8: Environments and the first deploy

### The idea: three stages

| | Development | Staging | Production |
|---|---|---|---|
| Where | Your Mac | A server | A server |
| Database | Docker MongoDB | Its **own** Atlas database | Its own Atlas database |
| Payments | Fake | Paymob / XPay **test mode** | Live keys |
| Email | Mailpit | A real sender, to your own address | A real sender |
| Who uses it | You | You and testers | Shoppers |
| Settings | `.env` | The platform's settings page | The platform's settings page |

The same image goes to staging first, then, after you've tried it, to production. Never "it worked in staging, but production runs a different build".

### A deploy, in order

```
1. CI is green on master
2. the image is built (from that commit)
3. npm run migrate        (in the new image, against the stage's database; Phase 9's migrations are safe to run twice)
4. new copies start; the platform waits for /health/ready → 200
5. traffic moves to the new copies
6. old copies get SIGTERM → graceful shutdown (Step 4)
```

Step 3 before step 4: the new code may need the new data shape. That's why Phase 9 taught "expand → migrate → contract": during step 5, old and new copies run **at the same time** against the same database, so both must work with it.

### What this step builds

- The platform's config file (which depends on decision 5), with two services from the one image (api, worker), the health check address, and the migrate step before start.
- A short runbook in the module doc: how to deploy, how to roll back (start the previous image again), where to see logs and errors, what to do when `/health/ready` is red.
- `src/config/env.validation.ts` checks the staging and production rules (for example: production refuses the fake payment provider, already true; staging must use test-mode keys).

### What only you can do

Creating accounts (the hosting platform, MongoDB Atlas, Sentry, the file storage) and typing passwords, keys and card details is **yours**: I never enter them. I'll tell you exactly which settings each service needs and where to paste them (always in the platform's settings, never in a file in Git). If you'd rather not create accounts now, Steps 0–7 are complete on their own, and Step 8 can wait (decision 5).

---

## Decisions for you (before we start)

1. **Logger:** `nestjs-pino` (recommended: JSON, fast, request logs and redaction built in, our 12 `new Logger(...)` lines stay as they are), or keep Nest's logger and only switch its output to JSON (fewer packages, but we'd write the request log and redaction ourselves)?
2. **Sentry:** add it, **off unless `SENTRY_DSN` is set** (recommended: the code and tests are ready, you create the free account whenever you want), or skip error tracking for now?
3. **Versioning:** `/v1` with **today's addresses kept working** for a transition, marked `Deprecation` (recommended: the Flutter app doesn't break on the day we merge), or move everything to `/v1` at once (simpler, but the app must be updated the same day)?
4. **CI:** run the **full e2e suite** in GitHub Actions with MongoDB, Redis and MinIO service containers (recommended: that's where most of our checks live; about the same few minutes as on your Mac), or only lint, unit tests and build (faster, much less proof)? And add **gitleaks** (scan for committed secrets): yes (recommended, it's free) or no?
5. **Deploy:** where, and when?
   - (a) **Build everything deploy-ready in this phase, and deploy staging together at the end**, on a platform that runs Docker images and has managed Redis (for example Railway, Render or Fly.io), with **MongoDB Atlas** for the database and an S3-compatible storage (for example Cloudflare R2) for files. You create the accounts; check each one's current prices and free limits when you sign up, they change often. (Recommended: you learn the real thing, on a staging copy with test payments.)
   - (b) A plain **VPS** (a rented Linux server) with Docker Compose: cheapest per month, and you learn more about servers, but you also maintain the server (updates, firewall, HTTPS certificates).
   - (c) **Not yet**: do Steps 0–7, skip Step 8 for now.
6. **Node version** for the image and CI: **26** (recommended: the same as your Mac, and an "LTS" version since October 2026: "long-term support", the kind servers are meant to run, with security fixes for about 2½ more years), or 24 (the previous LTS, supported for a shorter time)? Whichever you choose goes in `package.json` (`"engines"`), `.nvmrc`, the image and CI, so all four match.

**Your answers:** you chose every recommended answer:

1. `nestjs-pino` for the logs.
2. Sentry, off unless `SENTRY_DSN` is set.
3. `/v1`, with today's addresses kept working for a transition, marked `Deprecation`.
4. CI runs the full e2e suite with service containers, plus gitleaks.
5. (a) Build everything deploy-ready, then deploy staging together at the end (you create the accounts).
6. Node 26.

---

## When something goes wrong

| What you see | Why it happens | What to do |
|---|---|---|
| Logs show `"requestId":undefined` | The line was written outside a request (a job, startup), or before the request-id middleware ran | Jobs use the job id; check that the middleware is registered first in `configureApp` |
| A token or password appears in a log | A field not in the redaction list | Add the path to the redaction list, and a test for it |
| `/health/ready` is 503 but the app seems fine | One check is failing or too slow | Read the body: it names the check that failed |
| The platform keeps restarting the app | Liveness checks something outside the app, or the app starts slower than the platform waits | Liveness checks nothing outside; raise the platform's "start period" |
| Every request gets 404 after Step 3 | The client calls `/products`, the app now expects `/v1/products` | Old addresses are kept during the transition (decision 3); check the Flutter app's base URL |
| Payments stay "pending" after a deploy | The webhook address changed | Webhooks are version-neutral; compare the address in the Paymob/XPay dashboard with the app's |
| `docker stop` takes 10 s, then kills the app | `SIGTERM` doesn't reach Node (started with `npm start`, or a shell script) | `CMD ["node", "dist/main"]` |
| `permission denied` inside the container | The app tries to write a file as the non-root user | Write to `/tmp` or, better, don't write files (files go to the bucket, Phase 7) |
| CI: `Transaction numbers are only allowed on a replica set member` | The MongoDB service container isn't a replica set | Start it with `--replSet` and run `rs.initiate()` before the tests |
| CI is green, the deploy fails at start | A required setting is missing on the platform | The start-up check (`env.validation.ts`) prints which one: add it in the platform's settings |
| Every e2e test fails with `Exceeded timeout of 30000 ms for a hook` (on your Mac) | Docker isn't running | `docker ps`; start OrbStack, then `npm run db:up` |

---

## Done checklist

- [x] JSON logs via the chosen logger; `requestId` on every request's lines; one line per request; tokens, passwords and `Authorization` redacted (tested)
- [x] `/health/live` and `/health/ready` (MongoDB, Redis, shutting down); 503 within the time limit when Redis hangs
- [x] A crash answers with no stack (tested); (if chosen) Sentry, off without `SENTRY_DSN`, only 500s, redacted (tested with a fake transport)
- [x] `/v1/...` for every endpoint; webhooks and health unversioned; (if chosen) old addresses kept with `Deprecation`
- [x] Graceful shutdown tested: not ready at once, a request in progress still answered, a job in progress finished once, exit before the deadline
- [x] Two-instance test: rate limits, cache, logout, schedules, idempotency, uploads
- [x] Dockerfile: multi-stage, non-root, `.dockerignore` (no `.env`), one image for api and worker; size written down; `docker stop` is graceful
- [ ] CI on every PR: lint, unit, e2e, build, image build; (if chosen) gitleaks; run time written down
- [ ] (if chosen) Staging deployed: migrations before start, health check, runbook
- [x] Module doc `docs/16-production.md` (logs, health, errors, versioning, shutdown, Docker, CI, environments, deploy and rollback runbook)
- [ ] PR merged into `master`

---

## After this phase, you should be able to explain (in your own words)

- Why logs in production are JSON, and what a request id is for.
- The difference between liveness and readiness, and why "database down" must not restart the app.
- Why a stack trace goes to Sentry and never to the client.
- What a breaking change is, why a mobile app needs API versions, and why a webhook address must never move.
- What happens, step by step, between `SIGTERM` and the process exiting.
- What "stateless" means, and why in-memory rate limits break with two copies.
- Why the image is built in two stages, runs as a non-root user, and never contains `.env`.
- What CI proves that "it passes on my Mac" doesn't.
- Why migrations run **before** the new version starts, and why old and new code must both work with the database during a deploy.

---

## What actually happened

### The numbers

| What | Before Phase 11 | After |
|---|---|---|
| E2E tests | 600 | 631 (logs 8, health 7, Sentry 3, versions 6, shutdown 1, two copies 6) |
| Unit tests | 226 | 236 |
| Coverage, unit + e2e (floor 90/75/91/90) | — | 91.0% statements, 75.7% branches, 92.0% functions, 90.8% lines (867 tests) |
| Endpoints at `/v1/...` | 0 of 92 | all, except health (2) and the payment webhook and return page |
| Image size | no image | about 165 MB of Node and Alpine + 230 MB of app (first build: 271 MB of app) |
| Image build (first time, this Mac) | — | about 100 s |
| `docker stop` | — | 2 s with a 2 s drain, exit code 0 |
| Graceful shutdown of `node dist/main` | — | 503 during the drain, "closed cleanly in 1025 ms", exit code 0 |

### Step 0: logs

- `nestjs-pino`, with the request id from our own `X-Request-Id` middleware (Phase 8). Our 12 `new Logger(...)` lines didn't change.
- First surprise: the request line had no `requestId`. pino-http puts the id **inside** `req`, and our `req` serializer (which keeps only the method and a cleaned URL) dropped it. `quietReqLogger: true` puts it on every line instead.
- Second surprise: the job test found no job lines at all. In tests the schedules are off, so the outbox message never became a job; the test now runs the relay by hand, like the journey test (Phase 10).
- Jobs needed their own "context" (like the request id), so the job base class now wraps every job: the processors' `process()` became `handle()`, and `process()` runs it with the job id on every line, plus one `job done` line with the time.
- Running the real app showed `job done` every 5 seconds (the outbox relay's schedule): noise. Scheduled jobs now write it at `debug`.
- Seen red: query values not cleaned → the "no tokens" test failed.

### Step 1: health checks

- `@nestjs/terminus` 12 (it supports Nest 12). Redis gets our own 1 second limit: while Redis can't be reached, `ioredis` keeps the command waiting, so without a limit the check would hang.
- The "every route is classified" test (Phase 8) failed: the two new routes had to be put in its list on purpose. That's what it's for.
- Seen red: with a 10 s limit instead of 1 s, the "503 quickly" test failed (10,036 ms).

### Step 2: crash reports

- The "no stack trace to the client" test already existed (Phase 8). This step only added Sentry.
- Sentry 11 changed its options: `sendDefaultPii` is gone; a `dataCollection` setting now says what it may collect. Ours: no user info, no cookies, no bodies, no secret headers or query values. Our own `scrub()` runs last anyway.
- The test starts Sentry with a fake "transport", so events stay in memory: one event per 500 (with the request id and route, no token), none for 404/400, one for a dead-letter job, none for a job that will be retried.
- Seen red: without the report call, and with `scrub()` doing nothing.

### Step 3: versions

- Nest's URI versioning with `defaultVersion: ['1', VERSION_NEUTRAL]`: every route answers at `/v1/...` **and** at its old address, which adds `Deprecation: true`.
- Besides the webhook, the payment **return** page (`/payments/return`) must not move either: its address is inside payment sessions already started. Found while marking the webhook controller.
- The tests learned the prefix in one place: `t.http()` adds `/v1` (except for the addresses that never move), `t.rawHttp()` calls a path exactly as written. The 600 existing tests ran on `/v1` with no change; 3 tests that checked a logged path now expect `/v1/...`.
- The login timing test (Phase 8) failed twice in full parallel runs (ratios 2.5 and 0.78), and passed every time alone. It compared **averages** of 20 tries; one slow moment pulls an average far. It now compares **medians**. Checked that a real leak still fails it: skipping bcrypt for unknown emails gives a ratio of 0.04.

### Step 4: shutdown

- The plan was "mark not ready in a shutdown hook". It couldn't work: Nest runs `onModuleDestroy` first, and that's where BullMQ stops its workers, so readiness would turn 503 only after the jobs were done. Now `gracefulShutdown()` (`src/shutdown.ts`) handles the signal itself: not ready, drain, then `app.close()`, with a deadline. It replaced `enableShutdownHooks()` in `main.ts` and `worker.ts`.
- The real order inside `app.close()`, seen in the test: the job in progress finishes first (database still open), then the HTTP server stops listening and answers the request in progress, then everything closes.
- Seen red: marking "not ready" after the drain instead of before (readiness answered 200), and a deadline that never exits.

### Step 5: two copies

- 6 checks, all passed the first time: the design choices of Phases 5, 6 and 8 held.
- One check was wrong at first: "log out on A, the token fails on B". A normal logout ends one device's **session** (its refresh token); the short access token runs out by itself (Phase 8). It's "log out everywhere" that revokes access tokens at once, through Redis, so that's what the test checks.
- Seen red: copy B with its **own** Redis (database 14) failed the rate limit and "log out everywhere" checks (the cache uses a separate connection, so it still passed: a reminder that each shared thing needs its own check).

### Step 6: the image

- First build: 665 MB as Docker reports it; inside, 271 MB of app. Looking at what was in it:
  - `@sentry/node` brings plugins for **build tools** (webpack, vite, nitro): webpack, a `sentry` command-line tool and a code parser, about 45 MB, never loaded by the server;
  - TypeScript (23 MB) came in as an optional extra of `valibot`;
  - `sharp` brought its image library for both kinds of Linux (18 MB each); Alpine uses only one ("musl").
  `npm prune --omit=peer` and `npm ci --libc=musl` did not remove them, so the Dockerfile deletes them by name, with the reason. After: 230 MB of app.
- The guide's goal (under 250 MB in total) was not realistic: Node 26 alone is 141 MB. Written down instead of forced.
- `npm ci --ignore-scripts`: no package runs its own install script. `bcrypt`, `sharp` and `msgpackr` ship ready-built files for Alpine; checked by running the image (a login uses bcrypt; `sharp` loads). It also keeps out `@scarf/scarf`, which only sends usage statistics.
- The migration commands used `ts-node` (a dev tool, not in the image): `migrate:prod` and `migrate:status:prod` run the compiled code.
- Checked by running it against the Docker services: healthy, `/health/ready` 200, login 401 (bcrypt works), Sentry starts with `SENTRY_DSN`, runs as `node`, no `.env` inside, `docker stop` → exit 0 after the drain, the worker role from the same image, and `migrate:status:prod`. From inside a container, MongoDB needs `directConnection=true` (the replica set's member is called `localhost:27018`, which means the container itself there).

### Step 7: CI

- The e2e job uses the same `docker-compose.yml` as your Mac: MongoDB's health check already starts the replica set, MinIO's start script already makes the buckets. Settings: `.env.example` copied to `.env`, so CI never needs a real secret.
- gitleaks over the whole history (157 commits) found 2 things, both checked and accepted in `.gitleaksignore`: a test-only JWT key (Phase 8) and a badge link with `?token=` in the NestJS starter README (first commit).
- The CI run time is written down when the PR runs it (the workflow can only run on GitHub).

### Step 8: stages

- `APP_ENV` says which copy this is; staging and production both use `NODE_ENV=production` (same build). Staging refuses a live XPay key, production refuses a test key. Paymob's key format isn't checked: our code has no reliable rule for it, so the runbook says to use its test mode on staging.
- The runbook is in `docs/16-production.md`. Deploying staging needs your accounts: see the PR.

### Surprises

- The Node version changed under us mid-phase: after a restart, the shell found Node 22 (`/usr/local/bin`) before Node 26 (`/opt/homebrew/bin`), and every e2e file failed with `Must use import to load ES Module`. It looked like the new Sentry package had broken everything; removing it changed nothing, and `node -v` gave the answer. `"engines"` and `.nvmrc` now say which Node the project needs.
- Docker (OrbStack) had stopped again: if every test fails at once, look at the computer first.
- The one-off failures of a full run in Step 1 (3 uploads tests, 1 deleting test, all passing alone and in the next run) did not come back: `test:e2e:repeat 3` at the end passed 631 of 631 three times (130 s, 137 s, 124 s).
- Still open: since this phase, a full e2e run often ends with Jest's warning "A worker process has failed to exit gracefully" (4 of 5 runs; never on `master`). Every test passes, and a full run with `--detectOpenHandles` found no open handle (and no warning), so it looks like a worker that is slow to exit, not a leak. Worth a look if it ever comes with a failure.
