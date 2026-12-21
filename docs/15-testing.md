# Testing (Phase 10)

How the tests are organized, how to run each kind, what we fake and what we don't, and how to write a new test. Guide, with the reasons and the measured numbers: [phase-10-testing.md](./phase-10-testing.md).

## The commands

| Command | What it runs | Time (this Mac, 8 cores) |
|---------|--------------|------|
| `npm test` | Unit tests (`src/**/*.spec.ts`): no database, no network | ~5 s |
| `npm run test:watch` | Unit tests again on every save | |
| `npm run test:e2e` | E2E tests (`test/*.e2e-spec.ts`): the whole app over HTTP, real MongoDB/Redis/MinIO, up to 4 files in parallel | ~2 min |
| `npm run test:e2e -- <part of a file name>` | Only matching e2e files, e.g. `-- coupons` | |
| `npm run test:cov` | Unit tests with coverage | |
| `npm run test:cov:all` | Unit **and** e2e tests, one merged coverage report in `coverage/index.html`; **fails under the coverage floor** | ~2–3 min |
| `npm run test:e2e:repeat [-- 5]` | The e2e suite N times; lists every test that failed even once (flaky) | N × 2 min |
| `npm run test:mutation` | Stryker on the money code: plants small bugs, checks the unit tests notice; report in `reports/mutation/index.html`; fails under 95 % | ~35 s |
| `npm run test:debug` | Unit tests under the debugger | |

E2E tests need Docker running (`npm run db:up`).

Every script that starts Jest passes `--experimental-vm-modules` (a unit test, `src/testing/test-scripts.spec.ts`, checks this). Running `npx jest` by hand without it fails one test with *"A dynamic import callback was invoked without --experimental-vm-modules"*: use the npm scripts.

## Floors

| What | Floor | Measured (Phase 10) | Where |
|------|-------|----------|-------|
| Coverage, lines / branches / functions / statements | 90 / 75 / 91 / 90 % | 90.8 / 75.7 / 92.1 / 91.0 % | `jest.all.config.js` |
| Mutation score, money code | 95 % | 100 % | `stryker.config.mjs` |

Raise a floor when the number goes up. Never lower it to make a run pass: write the missing test.

## Which kind of test to write

| The thing to test | Kind | Example |
|---|---|---|
| A rule that only computes (money, dates, state changes) | **Unit**, as a table (`it.each`); for money also a property (`fast-check`) | `src/orders/totals.spec.ts`, `src/testing/money.properties.spec.ts` |
| A query, an index, a transaction, a race | **E2E** against the real database | `test/coupons.e2e-spec.ts` (200 parallel checkouts) |
| An endpoint: status codes, errors, who may call it | **E2E** over HTTP | `test/attributes.e2e-spec.ts` |
| A path through several features | The **smoke test** | `test/journey.e2e-spec.ts` |
| A fake standing in for an outside service | A **contract** test, shared with the real adapters | `src/payments/providers/provider-contract.spec.ts` |

If a rule is buried in a service method that also reads the database, move the rule into a pure function first (example: `src/coupons/coupon-rules.ts`), then unit-test the function.

## What we fake, and what we don't

**Fake what you don't own. Don't fake what you own.**

| Thing | In tests |
|---|---|
| MongoDB, Redis, MinIO | **Real** (Docker), separate test databases/prefix/bucket |
| Payment providers | **Fake** (`PAYMENT_PROVIDER=fake`); must pass the same contract test as Paymob and XPay |
| Email | **Fake**, kept in memory (`fakeEmails(app).sent`) |
| Time | Passed in (`now` arguments), never waited for |

## Each worker has its own world

E2E files run on up to 4 Jest workers at once (`maxWorkers` in `test/jest-e2e.config.js`: CPU cores − 1, at most 4). Worker *n* uses:

- MongoDB database `ecommerce_w<n>_test`;
- Redis database 15, every key starting with `test<n>` (`QUEUE_PREFIX`: queues, cache, rate limits, token revocations);
- the bucket `ecommerce-test` (shared: every file key contains a unique id).

Set in `test/setup-env.ts` from `test/utils/test-world.ts`. Safety checks refuse a database not ending in `_test` and a bucket not ending in `-test`.

## Writing an e2e test

```ts
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';

describe('My feature (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb(); // empties this worker's database, queues, rate limits, cache
    shop = shopHelpers(t);
    await shop.init();
  });
  afterAll(() => t.close());

  it('does the thing', async () => {
    const s = await shop.shopper();
    await t.http().get('/orders').set({ Authorization: `Bearer ${s.token}` }).expect(200);
  });
});
```

Rules that keep the suite fast and not flaky:

- Never wait a fixed time (`setTimeout`). Pass the time in, or wait for a **condition** (`drainQueues`, a promise "gate").
- Don't assume the order of results that have no `sort`.
- Don't use Redis keys or database names directly: use `process.env.QUEUE_PREFIX` and the test context.
- Watch every new test fail once (break the expected value), then make it pass.
- Run `npm run test:e2e:repeat` after touching anything about timing or shared state.

## The helpers in `test/utils`

| File | What it gives |
|------|---------------|
| `test-app.ts` | `createTestApp()` (the real app, same setup as `main.ts`) → `http()`, `getModel()`, `resetDb()`, `loginAsAdmin()`, `createCategory()`, `close()`; `ADMIN` |
| `shop.ts` | `shopHelpers(t)`: `init()`, `product()`, `shopper()` (with an address), `addToCart()`, `shownTotal()`, `checkout()`, `admin()` |
| `users.ts` | `shopperSignUp()`, `registerShopper()`, `bearer(token)`, `validAddress()` |
| `payments.ts` | `paymentHelpers(t, shop)`: `cardOrder()`, `deliver()` (a signed webhook, like the provider), `order()`, `payment()`, `outbox()`, `event()` |
| `jobs.ts` | `queueOf()`, `fakeEmails()`, `resetQueues()`, `drainQueues()` (wait until every queue is idle) |
| `query-plans.ts` | `captureQueries()` (MongoDB's profiler), `countQueries()` (proving no N+1, counted from the driver's own command events), `onlyFind()` |
| `storage.ts` | `assertTestBucket()`, `readyUpload()`, `imageUrls()` |
| `test-world.ts` | `testWorld(workerId)`: this worker's database and Redis prefix |
| `trust-one-proxy.ts`, `two-jwt-keys.ts` | Settings that must exist before the app module is imported: import them first |
