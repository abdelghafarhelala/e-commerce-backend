# Production (Phase 11)

How the app runs on a server: logs, health checks, crash reports, API versions, shutdown, the Docker image, CI, stages, and the deploy runbook. Guide, with the reasons and the measured numbers: [phase-11-production.md](./phase-11-production.md).

## Logs

- One JSON object per line ([`src/common/logging/logging.ts`](../src/common/logging/logging.ts), Pino through `nestjs-pino`). Readable "pretty" lines on your Mac (`LOG_FORMAT=pretty`, the default in development).
- Every line written during a request has `requestId`: the same as the `X-Request-Id` answer header and the audit log. A client may send its own `X-Request-Id` (short, plain characters).
- One line per request when it ends: method, path, status, `responseTime` (ms). Level: `info`, `warn` for 4xx, `error` for 5xx. Health checks are not logged.
- One line per queue job (`job done` / `job failed`) with `jobId`, `job` (`queue/name`) and `durationMs`. Scheduled jobs (the outbox relay every 5 s) write `job done` at `debug` only.
- Never written: headers (so no `Authorization`, no cookies); query values named `token`, `hmac`, `signature`, `code`, `password`, `secret`, `key` become `[Redacted]`; fields named `password`, `token`, `accessToken`, `refreshToken`… in logged objects become `[Redacted]`.
- `LOG_LEVEL`: `info` by default. Tests: `silent` (`LOG_LEVEL=info npm run test:e2e -- <file>` to see the lines).

To find everything about one request: search the logs for its `requestId` (the shopper's app shows the `X-Request-Id` of a failed answer).

## Health checks

| Address | Answers | 503 when |
|---|---|---|
| `GET /health/live` | The process is alive | Never because of MongoDB or Redis: the platform would restart every copy, which fixes nothing |
| `GET /health/ready` | MongoDB `ping`, Redis `PING` (1 s limit each), not shutting down | Any check fails; the body names it |

No login, no rate limit, no version prefix, nothing secret. Set the platform's health check to `/health/ready` (traffic) and, if it has a separate one, `/health/live` (restarts).

## Crash reports (Sentry)

- Off unless `SENTRY_DSN` is set ([`src/common/errors/sentry.ts`](../src/common/errors/sentry.ts), started by [`src/instrument.ts`](../src/instrument.ts) before the rest of the app).
- Sent: 500s (with `requestId`, route, and the user **id** only) and jobs that failed for good (with `jobId`, `job`). Not sent: 4xx.
- Never sent: headers with secrets, cookies, request bodies, secret query values, emails, IP addresses.
- `SENTRY_ENVIRONMENT` defaults to `APP_ENV`; set `SENTRY_RELEASE` to the Git commit so a crash says which version.
- The client still gets only `{"statusCode":500,"message":"Internal server error","data":null}`.

## API versions

- Every endpoint is at `/v1/...` ([`src/common/versioning.ts`](../src/common/versioning.ts)). A breaking change to one endpoint gets `/v2/...` for that endpoint; `/v1` stays until no old app uses it.
- The old addresses (`/products`, `/cart`…) still work for now, with a `Deprecation: true` header. When the Flutter app calls only `/v1`, remove `VERSION_NEUTRAL` from `defaultVersion`.
- **Never versioned** (others have them saved): `/health/*`, `/payments/webhooks/:provider` (Paymob and XPay dashboards), `/payments/return` (payment sessions already started), `/docs`, `/admin/queues`.
- What is breaking: removing or renaming a field or an endpoint, changing a type or a meaning, a new required field in a request. Not breaking: a new optional request field, a new field in an answer, a new endpoint.

## Shutdown

On `SIGTERM` (a deploy, `docker stop`) or Ctrl+C, [`src/shutdown.ts`](../src/shutdown.ts):

1. `/health/ready` answers 503 at once.
2. Waits `SHUTDOWN_DRAIN_MS` (5000 in production, 0 elsewhere): requests already on their way still arrive.
3. `app.close()`: queue workers finish their current job (MongoDB still open), the HTTP server answers the requests in progress and takes no new connections, then MongoDB and Redis close.
4. Exits with 0. If it takes longer than `SHUTDOWN_TIMEOUT_MS` (25 s), it logs it and exits with 1.

**The platform must wait longer than drain + timeout** before its hard kill: Docker's default is 10 s (`docker stop -t 30`, or `stop_grace_period: 30s` in compose); on a hosting platform, look for "stop timeout", "drain" or "grace period".

## Two or more copies

The app keeps nothing important in its own memory: rate limits, cache, token revocations, schedules and idempotency keys are in Redis or MongoDB, so any number of API copies can run behind one load balancer. Proven by [`test/two-instances.e2e-spec.ts`](../test/two-instances.e2e-spec.ts). New feature that remembers something? Put it in Redis or MongoDB, and add a check to that test.

Run the worker separately (`APP_ROLE=worker`); the API copies use `APP_ROLE=api`. Several workers are fine: BullMQ gives each job to one worker.

## The Docker image

[`Dockerfile`](../Dockerfile): two stages (build, then run), `node:26-alpine`, runs as the `node` user, no `.env` inside ([`.dockerignore`](../.dockerignore)), installed with `npm ci --ignore-scripts`.

```bash
docker build -t ecommerce-api .
```

| Role | Command |
|---|---|
| API | `node dist/main` (the default) |
| Worker | `node dist/worker` with `APP_ROLE=worker` |
| Migrations | `npm run migrate:prod` (and `npm run migrate:status:prod`) |

Settings come from the platform (or `docker run --env-file <file>`). Size: about 165 MB of Node and Alpine, plus about 230 MB of app (Phase 11 numbers).

## CI

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml), on every pull request and every push to `master`:

| Job | What |
|---|---|
| Lint, unit tests, build | `eslint` (no `--fix`), `prettier --check`, `npm test`, `npm run build` |
| E2E tests | `docker compose up -d --wait mongo redis minio`, `.env.example` copied to `.env`, `npm run test:e2e` |
| Docker image builds | `docker build`; checks the user is `node` and there is no `.env` |
| No secrets committed | gitleaks over the whole history; accepted findings in [`.gitleaksignore`](../.gitleaksignore), each with a reason |

On GitHub you can require these to pass before merging: Settings → Branches → a branch protection rule for `master` → "Require status checks to pass" (your choice; it's a repository setting).

## Stages

| | Development | Staging | Production |
|---|---|---|---|
| `NODE_ENV` | `development` | `production` | `production` |
| `APP_ENV` | `development` (default) | `staging` | `production` (default) |
| Payments | `fake` | XPay `sk_test_…` / Paymob test mode | XPay `sk_live_…` / Paymob live |
| Database | Docker MongoDB | Its own Atlas database | Its own Atlas database |
| Settings | `.env` | The platform's settings page | The platform's settings page |

The app refuses to start with a live XPay or Paymob key on staging, a test one in production, `APP_ENV=staging` without `NODE_ENV=production`, the example JWT secret in production, or the fake payment provider in production.

## Runbook

### Deploy

Staging on free services, click by click: [17-staging-free.md](./17-staging-free.md) (there, the app runs its own migrations as it starts: `MIGRATE_ON_START=true`).


1. CI is green on `master`.
2. Build the image from that commit (the platform usually does this from the Dockerfile).
3. **Migrations first**: `npm run migrate:prod` in the new image, against this stage's database. Safe to run twice. Old and new code run side by side for a moment, so changes to stored data follow "expand → migrate → contract" (Phase 9).
4. Start the new copies (API and worker). The platform waits for `/health/ready` → 200.
5. Traffic moves to the new copies; the old ones get `SIGTERM` and shut down gracefully.

### Roll back

Start the previous image again. Migrations stay: each one keeps the data readable by the previous version (expand → migrate → contract), which is exactly why we work that way. Never "undo" a migration by hand under pressure.

### Something is wrong

| You see | First look |
|---|---|
| `/health/ready` is 503 | Its body names the failing check (`mongodb`, `redis`, `app: shutting down`) |
| The app won't start | Its first log lines: the settings check lists every missing or wrong setting |
| A shopper reports an error | Their `X-Request-Id` → search the logs for that `requestId` |
| 500s | Sentry (grouped, with the request id) |
| Payments stuck "pending" | The webhook address in the Paymob/XPay dashboard (`/payments/webhooks/<provider>`, never `/v1`); `GET /admin/jobs/failed` |
| Jobs not running | Is the worker up? Its log has `worker running`; the queue dashboard is at `/admin/queues` |
| Deploys cut requests off | The platform's stop timeout must be longer than `SHUTDOWN_DRAIN_MS` + `SHUTDOWN_TIMEOUT_MS` |

## On your Mac

- The project needs Node 26 (`.nvmrc`, `"engines"` in `package.json`). If `node -v` shows another version, the e2e tests fail to load with `Must use import to load ES Module`: put the right Node first in your `PATH` (Homebrew: `/opt/homebrew/bin`).
- To try the image with your local services, see the Phase 11 guide's "What actually happened" (MongoDB needs `directConnection=true` from inside a container).
