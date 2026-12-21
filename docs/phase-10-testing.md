# Phase 10: Testing (review what we built, fill the gaps)

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 9](./phase-9-data-modeling.md) merged.

This guide is written for someone **learning** backend. Every new word is explained the first time it appears, and there is a **word list** right below. If a sentence still doesn't make sense, that's a bug in this guide: ask, and we fix the guide.

We have written tests in every phase so far: test first, watch it fail, then make it pass. So this phase is not "start testing". It is a **review**: we look at all our tests from the outside, measure what they really cover, fix what is broken or slow, and fill the gaps. On a real team, this is the work that makes people trust the test suite, so they dare to change code.

---

## Words you will meet (read this first)

| Word | What it means, in plain words |
|---|---|
| **Test suite** | All our tests together. Also one test file (Jest calls each file a "suite"). |
| **Unit test** | Tests **one small piece of code alone**, usually a function, with no database and no network. Very fast (milliseconds). Example: "10 % off 15,050 piasters is 13,545". Our unit tests are the `src/**/*.spec.ts` files. |
| **Pure function** | A function whose answer depends **only** on what you give it, and that changes nothing else. `computeEffectivePrice(price, discount)` is pure. Pure functions are the easiest code to unit-test. |
| **Integration test** | Tests a piece of our code **together with a real thing it uses**, usually the database. Slower than a unit test, but it catches mistakes a unit test can't, like a wrong query or a missing index. |
| **E2E test** ("end to end") | Starts the **whole app** and talks to it over HTTP, like the Flutter app does. Our `test/*.e2e-spec.ts` files. They are integration tests too: they use the real MongoDB, Redis and MinIO. |
| **Mock / fake** | A stand-in for a real thing, used in tests. A **fake** is a small working copy (our fake payment provider answers like Paymob, but never charges anyone). A **mock** records how it was called so the test can check it. |
| **Coverage** | Which lines of our code ran at least once during the tests, as a percentage. 80 % coverage means 20 % of the lines never ran in any test. High coverage doesn't prove the tests are good; **low** coverage proves some code is not tested at all. |
| **Branch** (in coverage) | Each way an `if` can go. `if (x) a() else b()` has 2 branches. A test that only tries `x = true` covers 1 of 2. |
| **Flaky test** | A test that sometimes passes and sometimes fails, **with no code change**. Usually because of time, order, or shared state. Worse than no test: people learn to ignore red. |
| **Smoke test** | One test that walks the most important path from start to end, just to see that nothing is on fire. Ours will be: sign up → buy → pay → review. |
| **Fixture** | Ready-made test data, like a product with 3 variants. Our `test/utils/shop.ts` builds fixtures. |
| **Test isolation** | Each test starts from a known state and doesn't depend on what other tests did. We do it with `resetDb()` before every test. |
| **Parallel tests** | Running several test files at the same time, on several CPU cores. Today ours run **one at a time** (`--runInBand`) because they share one database. |
| **Mutation testing** | A tool changes our code on purpose (turns `<` into `<=`, `+` into `-`) and runs the tests. If the tests still pass, they didn't notice the bug: that's a hole in the tests. It tests the **tests**. |
| **Property-based test** | Instead of 3 hand-picked examples, the tool tries hundreds of random inputs and checks a rule that must always hold ("the discount is never more than the price"). |

---

## Why this phase exists

Here is what the tests look like **today** (measured on `master` after Phase 9, before writing this guide; the e2e coverage needed a hand-made Jest config, which Step 0 turns into a script):

| What | Today |
|---|---|
| Unit tests (`npm test`) | 17 files, 131 tests, about 5 seconds |
| E2E tests (`npm run test:e2e`) | 68 files, 581 tests, about **5 minutes** (one file at a time) |
| Lines run by the unit tests alone | 15 % |
| Lines run by the e2e tests alone | **88.5 %** (4,839 of 5,468) |
| Branches (each way an `if` can go) run by the e2e tests | **72.8 %**: about 1 in 4 `if`s is only ever tried one way |
| The money code (`pricing.ts`, `discount.ts`, `totals.ts`, `order-state.ts`) | 100 % of lines, but `totals.ts` and the coupon rules **only through HTTP**: no unit test |
| `src/attributes/attributes.service.ts` | **22 %** of lines: the least tested feature |
| Payment adapters (`paymob`, `xpay`) | Under 10 % in e2e (tests use the fake), covered by their own unit tests |
| `main.ts`, `seed.ts`, `migrate.ts` | 0 %: started by hand, never by a test |
| Real-time waits in tests | 5 (`setTimeout`), the longest 2.1 seconds |
| Continuous integration (tests run by GitHub on every PR) | None yet (that's Phase 11) |

What this tells us:

1. **The e2e tests do most of the work.** That's on purpose: since Phase 1 we test against the real database, because most of our bugs were in queries and transactions, not in arithmetic. Keep it that way.
2. **88 % of lines is good, but 73 % of branches says where to look.** A quarter of our `if`s were only ever tried one way. And the money rules (`totals.ts`, the coupon rules) are tested only "from far away", through HTTP. When such a test fails, it takes a while to find which rule broke. Unit tests point at the line.
3. **One feature is barely tested:** attributes (22 %). It was built before we wrote tests first.
4. **Three test scripts are broken.** `npm run test:cov`, `npm run test:watch` and `npm run test:debug` don't pass the Node flag that `npm test` uses (`--experimental-vm-modules`). With them, one unit test (`dto-type-checks.spec.ts`) fails with *"A dynamic import callback was invoked without --experimental-vm-modules"*. Nobody noticed, because nobody ran them.
5. **No single test walks the whole shopping path.** Each part is tested (cart, checkout, webhook, reviews), but never one after the other, as a real shopper does it.
6. **The e2e run takes about 5 minutes**, one file at a time. That's long enough that people stop running all of it before pushing.
7. **A few tests wait on the real clock** (for example 2.1 seconds in `uploads.e2e-spec.ts`). Real waits make tests slow and, on a busy computer, flaky.

---

## What we fake, and what we don't (the rule)

This is the most important idea of the phase, so it comes before the steps.

> **Fake what you don't own. Don't fake what you own.**

| Thing | Real or fake in tests | Why |
|---|---|---|
| MongoDB | **Real** (the `ecommerce_test` database) | It's ours: our queries, indexes and transactions are exactly what we want to test. A fake database would happily accept a query that the real one rejects |
| Redis | **Real** (database 15, prefix `test`) | Ours: rate limits, cache, queues |
| MinIO (files) | **Real** (bucket `ecommerce-test`), a fake in a few failure tests | Ours. The fake is only for "the storage is down" tests |
| Payment providers (Paymob, XPay) | **Fake** (`PAYMENT_PROVIDER=fake`) | Not ours. A real call costs money, needs the internet, and we can't make Paymob fail on demand |
| Email (SMTP) | **Fake** (`EMAIL_TRANSPORT=fake`, kept in memory) | Not ours. Tests read the "sent" emails from memory |
| The clock | Moved by the test where time matters | Waiting 15 real minutes for a payment deadline is not a test |

A fake is only useful if it behaves like the real thing. That's why the Paymob and XPay adapters have unit tests (Phase 4) with webhook bodies and signatures built the way each provider's documentation describes, and the fake provider follows the same interface. But the fake and the real adapters are tested by **different** test lists today. Step 5 makes them pass the **same** one.

---

## The steps

```
Step 0   Fix the broken test scripts, and measure coverage of everything
Step 1   Fill the gaps: unit tables for the money rules, e2e tests for attributes
Step 2   The smoke test: sign up → buy → pay by card → delivered → review
Step 3   No more waiting on the real clock; hunt flaky tests
Step 4   Faster e2e: run test files in parallel, one database per worker
Step 5   Fakes that behave like the real thing: one shared test list for every payment provider
Step 6   Do the tests catch bugs? Mutation testing on the money code
```

Each step is one commit, with its own tests (yes, tests for the tests, where it makes sense).

---

## Step 0: Fix the scripts, measure everything

### The problem

`npm test` works. `npm run test:cov`, `test:watch` and `test:debug` don't (see above). And there is no command that measures coverage of the **e2e** tests, where most of our checks live. So the numbers above had to be measured by hand.

### The idea

- Give all test scripts the same Node flags (one place, so they can't drift apart again).
- Add `npm run test:cov:all`: unit **and** e2e coverage, merged into one report (`coverage/` folder, with an HTML page you can open and click through, file by file, line by line: red lines never ran).
- Add a **coverage floor** (Jest's `coverageThreshold`): if coverage drops below the number, the run fails. It doesn't make tests good; it stops new code from arriving with **no** tests.

### Tests first

- Run `npm run test:cov` before the fix: it fails (that's our red).
- After: `test:cov`, `test:watch` (start, then quit) and `test:cov:all` all work.
- Temporarily delete one test, run `test:cov:all`: it fails because coverage went under the floor. Put the test back.

---

## Step 1: Fill the gaps

### What has none today

| Code | What it decides | Tested today |
|---|---|---|
| `src/orders/totals.ts` | subtotal − coupon + shipping = total; free shipping threshold | Only through checkout over HTTP |
| `CouponsService.discountFor` | percent or fixed, the `maxDiscount` cap, never above the subtotal | Only through HTTP |
| The coupon checks (dates, active, minimum subtotal, uses) | Which reason a coupon is refused with | Only through HTTP |
| `src/products/discount.ts` | Reading and writing the stored discount | Partly |

And one feature that isn't a money rule but has the least tests of all: **attributes** (22 % of lines). It gets normal e2e tests (create, list, update, delete, the errors), like every feature since Phase 2.

### The idea: tables of examples

A money rule is best tested with a **table**: each row is one case, with the input and the exact expected answer. Jest has `it.each` for this:

```ts
it.each([
  // subtotal, coupon, expected shipping, expected total
  [10000,     0,      5000,              15000],  // under the threshold: pay shipping
  [100000,    0,      0,                 100000], // over: free
  [100000,    5000,   5000,              100000], // the coupon brings it UNDER: shipping again
])('subtotal %i, coupon %i', (subtotal, coupon, shipping, total) => { ... });
```

Look at the third row: that's the rule from Phase 9 (shipping is decided **after** the coupon). Written as a row, it's impossible to miss. The **edges** matter most: exactly at the threshold, one piaster below, a coupon bigger than the subtotal, 0.

If a rule is hidden inside a service method that also reads the database, we first move the rule into a **pure function** (same code, just separated). The service calls the function; the test calls it directly. This is the usual way to make code testable: separate "deciding" from "reading and writing".

### Optional: property-based tests (decision 3)

A tool like `fast-check` tries hundreds of random prices and discounts and checks rules that must **always** hold:

- the price after a discount is never negative and never above the price;
- a coupon never takes off more than the subtotal;
- every amount stays an integer (piasters).

### Tests first

The tables themselves. Each new table must fail at least once while you write it (change one expected number, see red, put it back): a test you never saw fail may not be testing anything.

---

## Step 2: The smoke test

One test file, `test/journey.e2e-spec.ts`, that does what a real shopper does, in order, through HTTP only:

```
register → read the verification email (fake inbox) → verify → log in
→ browse the store → add 2 items to the cart → preview a coupon
→ checkout by card → the fake provider's webhook says "paid"
→ order is paid → admin ships, then delivers → the shopper writes a review
→ the product page shows the new rating
```

No shortcuts: no writing to the database directly, no calling services. If this test passes, the main path works. If any step breaks, this test says **which step**, because each step checks its answer before going on.

Why have it when every part is tested? Because the parts are tested **apart**. Bugs like to live **between** them: a field one step writes and the next one reads under another name; a cache that isn't cleared between "paid" and "product page".

### Tests first

Written step by step: each new step fails first (the endpoint answer isn't checked yet, or the expected value is wrong on purpose), then passes.

---

## Step 3: No more real waiting; hunt flaky tests

### The problem

A test that waits 2 seconds for "time to pass" is slow, and on a busy computer 2 seconds may not be enough: flaky. We have a few `setTimeout` waits in tests (one of 2.1 seconds in `uploads.e2e-spec.ts`), and helpers that poll queues every 25 ms.

### The idea

- Where the code asks "what time is it?", the test should **set** the time, not wait for it. Many of our services already take the time as an argument (`now`), from Phases 4 and 5. Where one doesn't, we add it.
- Where a test waits for a background job, it should wait for the **job to finish** (we have `drainQueues`), not for a fixed number of milliseconds.
- **Hunting flaky tests:** run the whole e2e suite 5 times in a row (a small script, `npm run test:e2e:repeat`). Any test that fails even once gets fixed or explained. We write down what we find.

Common causes we'll look for:

| Cause | Example | Fix |
|---|---|---|
| Real time | "expires in 1 second", then wait 1.1 s | Set the clock |
| Order of results | A list with no `sort`, compared to an array | Sort, or compare as a set |
| Shared state | A test leaves a rate-limit counter for the next | Reset in `beforeEach` (we already do for most) |
| Parallel requests | Two requests in `Promise.all` expected in a fixed order | Check results without assuming order |

### Tests first

The repeat script itself, then each flaky test we find: first make it fail on purpose (for example, slow the computer down with a busy loop, or run it 50 times), then fix.

---

## Step 4: Faster e2e, in parallel

### The problem

68 e2e files, one after the other: about 5 minutes. They must run one at a time today because they all use **one** database, `ecommerce_test`, and `resetDb()` empties it before each test. Two files at once would empty each other's data.

### The idea

Jest runs files on several **workers** (separate processes). Each worker gets a number, `JEST_WORKER_ID` (1, 2, 3...). So each worker gets its **own** world:

| Shared thing | Per worker |
|---|---|
| MongoDB database | `ecommerce_test_1`, `ecommerce_test_2`... |
| Redis | prefix `test1`, `test2`... (keys and queues never mix) |
| MinIO bucket | same bucket, a folder per worker |

Then `--runInBand` goes away and Jest uses (say) 4 workers. The safety checks stay: the database name must still contain `_test`, and the bucket must still end in `-test`.

We measure before and after. A few tests may not like running in parallel (for example ones that measure timing, like login timing from Phase 8); they can be marked to run alone.

### Tests first

- Before: time the full run (we have about 5 minutes).
- A test that checks two workers really get two different databases and prefixes.
- After: the full run passes 5 times in a row (Step 3's script), and we write down the new time.

---

## Step 5: Fakes that behave like the real thing

### The problem

The fake payment provider is used by hundreds of e2e tests. If it behaves differently from Paymob (for example, accepts a webhook that Paymob would sign differently, or returns an amount in pounds instead of piasters), all those tests pass while production breaks.

### The idea: one test list, run against every adapter

Write the rules **once**, as a function that receives an adapter, and run it for the fake, Paymob and XPay:

```ts
describe.each([
  ['fake', makeFake],
  ['paymob', makePaymobForTests],
  ['xpay', makeXpayForTests],
])('%s provider', (_, make) => {
  it('amounts are integers in piasters', ...);
  it('a webhook with a wrong signature is refused', ...);
  it('the same webhook twice gives the same event id', ...);
});
```

Paymob and XPay don't call the internet here: the tests build their webhook bodies and signatures the way each provider's documentation describes, with a test secret (as the Phase 4 unit tests already do). This is called a **contract test**: it checks that every adapter keeps the same promises (the "contract"). The same idea fits the email sender (fake vs SMTP) and file storage (fake vs MinIO).

### Tests first

The shared list, first run on the fake only. Then add Paymob: any rule it breaks is either a bug in the adapter, or a wrong rule (and then the fake was wrong too).

---

## Step 6: Do the tests catch bugs? (mutation testing)

### The idea

Coverage tells you a line **ran**. It doesn't tell you a test would **notice** if the line were wrong. Example: a test calls `discountFor(...)` but forgets to check the answer. Coverage: 100 %. Protection: zero.

A mutation tool (Stryker, decision 4) makes hundreds of tiny wrong versions of our code ("mutants"): `<` becomes `<=`, `Math.floor` becomes `Math.ceil`, `+ 1` becomes `- 1`. For each, it runs the tests:

- tests fail → the mutant is **killed** (good: the tests noticed);
- tests pass → the mutant **survived** (a hole: write the missing check).

It is slow (it runs the tests hundreds of times), so we run it only on the money code (`pricing.ts`, `discount.ts`, `totals.ts`, the coupon rules), with the fast unit tests, and not on every commit.

### Tests first

Run it, write down the score, then add checks until every surviving mutant is killed or explained (some mutants change nothing that matters: for example `>= 0` vs `> 0` when 0 can't happen).

---

## Decisions for you (before we start)

1. **Coverage floor:** fail the run under a fixed number (recommended: set it just under what we measure after Step 1, so it only stops things from getting **worse**), or no floor (just a report)?
2. **Database for tests:** keep the **real MongoDB in Docker** we use today (recommended: same as production, already works, a replica set for transactions), or switch to `mongodb-memory-server` (a MongoDB started by the tests themselves: no Docker needed, but a download on first run, and Redis/MinIO still need Docker anyway)?
3. **Property-based tests** with `fast-check` for the money rules: yes (recommended: one new small dev package, and it finds edge cases nobody thinks of) or only tables of examples?
4. **Mutation testing** with Stryker on the money code: yes, run by hand (recommended: `npm run test:mutation`, a few minutes, not in every run) or skip it?
5. **Parallel e2e:** how many workers? Recommended: Jest's default (CPU cores − 1), capped at 4, so the Docker services aren't overloaded.

**Your answers:** you chose every recommended answer:

1. A coverage floor, set just under what we measure after Step 1.
2. Keep the real MongoDB in Docker.
3. Property-based tests with `fast-check` for the money rules.
4. Mutation testing with Stryker on the money code, run by hand (`npm run test:mutation`).
5. Parallel e2e: Jest's default number of workers, capped at 4.

---

## When something goes wrong

| What you see | Why it happens | What to do |
|---|---|---|
| `A dynamic import callback was invoked without --experimental-vm-modules` | A test script without the Node flag | Use the npm scripts, not `npx jest` directly (fixed in Step 0) |
| A test passes alone but fails in the full run | Shared state from an earlier test | Check what `resetDb()` doesn't reset (rate limits, cache, queues, files) |
| A test fails once in 5 runs | Flaky: time, order or shared state | Step 3's table of causes |
| `Refusing to run tests against "ecommerce"` | `MONGO_URI` points at the dev database | Good: the safety check worked. Tests always use a `_test` database |
| Parallel run: random `E11000` or missing data | Two workers share a database or a Redis prefix | Check each worker's names (Step 4's test) |
| Coverage went down, run fails | New code with no tests | Add the tests; don't lower the floor |
| Every test fails with `Exceeded timeout of 30000 ms for a hook` | Docker (MongoDB, Redis) isn't running | `docker ps`; start OrbStack, then `npm run db:up` |
| Stryker runs for an hour | It's mutating too much code, or running e2e tests | Limit it to the money files and unit tests |

---

## Done checklist

- [x] `test:cov`, `test:watch`, `test:debug` work; `test:cov:all` gives one merged report; a coverage floor
- [x] Unit tables for totals, coupon discount and coupon checks; every new table seen failing once
- [x] Attributes service tested (from 22 % of lines)
- [x] (if chosen) property-based tests for the money rules
- [x] `test/journey.e2e-spec.ts`: sign up → buy → pay → deliver → review, HTTP only
- [x] No real-time waits left without a reason; `test:e2e:repeat` passes 5 runs in a row
- [x] Parallel e2e: one database and Redis prefix per worker; time before and after written down
- [x] One shared contract test list for fake, Paymob and XPay
- [x] (if chosen) Stryker on the money code; score written down; survivors killed or explained
- [x] Reference doc `docs/15-testing.md` (how to run each kind of test, the fake/real rule, how to write a new test, the helpers in `test/utils`)
- [ ] PR merged into `master`

---

## After this phase, you should be able to explain (in your own words)

- The difference between a unit, an integration and an e2e test, and which one to write for a given bug.
- Why we test against the real database, and what we fake instead (and why).
- What coverage measures, and what it can't tell you.
- What makes a test flaky, and three ways to fix one.
- Why tests sharing one database must run one at a time, and how to run them in parallel anyway.
- What a contract test is, and why a fake needs one.
- What mutation testing finds that coverage doesn't.

---

## What actually happened

### The numbers

| What | Before Phase 10 | After |
|---|---|---|
| Unit tests | 131, 15 % of lines | 226 (unit tests alone still cover little: most code is checked by e2e) |
| E2E tests | 581 | 600 |
| Coverage, unit + e2e merged (lines / branches) | could not be measured together | 90.8 % / 75.7 % (floor: 90 / 75) |
| `attributes.service.ts` lines covered | 22 % | 96 % |
| Full e2e run | about 300 s, one file at a time | about 95–140 s, 4 workers |
| Mutation score, money code | not measured | 80.7 % on the first run, then 100 % |
| `test:cov`, `test:watch`, `test:debug` | broken (missing Node flag) | work, and a unit test checks every Jest script has the flag |

### Step 0: the scripts and merged coverage

- Three scripts were broken since Phase 1: they ran Jest without `--experimental-vm-modules`. Now every Jest script has it, and `src/testing/test-scripts.spec.ts` fails if a new one forgets it.
- `npm run test:cov:all` runs unit and e2e tests as two Jest "projects" and merges their coverage into one report.
- Two surprises while setting it up:
  - Coverage from e2e tests first came out as 0. Jest only counts files inside a project's `rootDir`, and the e2e project's root was `test/`. Fix: both projects use the repository root.
  - `testTimeout` is ignored inside a project (it is a global setting), so slow tests died at 5 s. Fix: set it at the top level.
- The login timing test (Phase 8: a wrong email and a wrong password must take the same time) failed under coverage. Coverage adds counting code everywhere, which changes timings. Plain runs gave ratios of 0.98–1.01, so there was no real leak. The coverage scripts set `MEASURING_COVERAGE=1`, and that test skips its timing check then.

### Step 1: filling the gaps; 3 real bugs

- Money rules got tables (`it.each`): order totals, coupon discount, and the coupon checks (moved into a pure function, `src/coupons/coupon-rules.ts`, so they can be tested without a database).
- `fast-check` properties: "a discounted price is a whole number between 0 and the price", "a bigger percentage never gives a higher price", "a coupon never takes more than the subtotal", "a total is never negative". When I removed the `Math.max(0, …)` guard on purpose, fast-check found the smallest breaking case by itself: a 1-piaster discount on a price of 0.
- Writing tests for attributes and categories found **3 real bugs**:
  1. An Arabic name (for example «مقاس») gave a **500**. The slug was made with an English-only rule, came out empty, and MongoDB refused the empty required field. Now slugs keep any letter or digit, in any language (`src/common/text/slug.ts`).
  2. A name of only spaces gave a **500** too. Names are now trimmed before validation, so "   " is a clear 400.
  3. A slug typed by the admin was saved as typed ("Big Size!"). Now it is cleaned the same way.
- The coverage floor was set just under the measured numbers: 90 / 75 / 91 / 90 %. Running only the unit tests now fails (15 %), which shows the floor works.

### Step 2: the smoke test

`test/journey.e2e-spec.ts` does what a real shopper does, only through HTTP: sign up, open the email link, log in, browse, add 2 mugs and a plate, use the coupon `WELCOME10`, pay by card (a signed fake webhook), the admin delivers the order, the shopper reviews the mug. At the end it checks the stock (8 and 9), the rating (5) and the coupon's use count (1). It passed on its first run; breaking the expected rating made it fail at the right line.

### Step 3: no fixed waits; the flaky hunt

- Three tests waited for real time to pass. Now none do:
  - The "expired upload link" test signs the link 60 seconds **in the past** with a 1 second life, instead of waiting for it to expire. A second link, also signed in the past but still valid, must work, so the test proves it is the expiry that refuses it.
  - The rate-limit test deletes the counters instead of waiting 20 ms for them to expire.
  - The migration lock race uses two promises as "gates" (one says "the first run has the lock", one lets it finish) instead of a 200 ms timer.
- `npm run test:e2e:repeat` runs the whole suite N times and lists every test that failed even once.
- The first 5-run hunt: 598 of 600 tests passed every time. **Two tests failed once each**: the query-count and query-plans tests, which read MongoDB's profiler (its log of every query). Each time, the log was missing exactly one query, never had an extra one, and it was not always the same query. The likely cause: MongoDB writes a log entry a moment after the answer reaches us, and on a busy computer (4 workers) the test read the log too early. Fix: after the request, wait until the log stops growing (a wait for a condition, at most 2 seconds), then read it.
- Checking the fix: 5 more full runs, **600 of 600 passed every time** (94–111 s each).

### Step 4: parallel e2e

- Each worker gets its own world: database `ecommerce_w<n>_test` and Redis prefix `test<n>` (`test/utils/test-world.ts`, used by `test/setup-env.ts`). A test checks that 4 workers get 4 different names, all ending in `_test`.
- The tests that cleaned Redis with the fixed pattern `test:rate:*` now use the worker's own prefix.
- The file bucket did **not** need one per worker: every uploaded file's key already contains a unique id, so workers never collide there.
- Time: about **300 s → about 124 s** (later runs 110–140 s) on this 8-core Mac, with 4 workers.

### Step 5: the contract test

`src/payments/providers/provider-contract.spec.ts` is one list of 6 promises, run against the fake, Paymob and XPay (18 tests). Each provider gets a small "harness" that builds a webhook in that provider's own format and signs it its own way. All 18 passed on the first run: the fake already behaved like the real ones. To see the contract catch a bad fake, I made the fake report pounds instead of piasters for a moment: the "amount in piasters" promise failed. Then I put it back.

### Step 6: mutation testing

- `npm run test:mutation` runs Stryker on `pricing.ts`, `discount.ts`, `totals.ts` and `coupon-rules.ts`, with only the unit tests that check them. It takes about 35 seconds.
- It also needed the `--experimental-vm-modules` flag (same problem as Step 0).
- **First score: 80.7 %.** What survived:
  - `discount.ts` (the stored discount from Phase 9): 15 changes that **no unit test even reached**, because only e2e tests used it.
  - `pricing.ts`: removing the "no discount → full price" check, or changing `||` to `&&`, went unnoticed. No test tried a half-filled discount (a type with no value, or a value with no type).
- New tables, `src/products/pricing.spec.ts` and `src/products/discount.spec.ts`, killed them. **Final score: 100 %.**
- One mutant was "equivalent": it changes the code but not the result (dropping the `discountValue == null` half of the check gives the same full price, because both formulas then subtract 0). It is marked in `pricing.ts` with a comment saying why, so Stryker skips it.
- The run now fails under 95 %.

### Surprises

- The biggest win was not speed or numbers: writing tests for code nobody had tested (attributes, categories) found 3 bugs that gave a 500 to real input.
- Mutation testing found holes that 90 % coverage hid. Coverage said `discount.ts` was covered; it was, but only by e2e tests that never checked its edge cases.
- Timing tests and coverage don't mix: measuring code changes how fast it runs.
- Mid-phase, Docker stopped (OrbStack had quit), and a 5-run hunt reported all 600 tests failing. Every test timed out in its setup, even unrelated ones, which pointed to the environment, not the code. If everything fails at once, check `docker ps` first.
