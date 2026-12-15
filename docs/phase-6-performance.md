# Phase 6: Performance (queries, indexes, caching)

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 5](./phase-5-background-jobs.md) merged: we reuse its Redis client and queues (cache invalidation, a nightly consistency job).

## Why we need this phase

With the 1,000 seeded products, every endpoint feels fast. That's the trap: **performance problems only appear with real amounts of data**. With 100,000 products and 300,000 variants, the same code behaves very differently:

| What the code does today | What happens at 100k products | What we do |
|---|---|---|
| `GET /store/products?minPrice=…` runs `$lookup` on **all** variants of **every** product, then filters | Reads ~300k variants per request: seconds | Store `minPrice`, `maxPrice`, `inStock` **on the product** (denormalize) and index them |
| `?search=mug` uses `$regex` with `$options: 'i'` on name and slug | A case-insensitive regex can't use an index: it reads every product | A **text index** (or a prefix search on a normalized field) |
| `?page=5000` uses `skip(49990)` | MongoDB reads and throws away 49,990 documents | **Cursor (keyset) pagination**: `?after=<cursor>` |
| Every list runs `countDocuments` for `totalPages` | Counting 100k matching docs on every page | `hasMore` instead of a total on the storefront |
| `GET /store/categories/tree` reads every category on every request | The same answer computed 1,000×/minute | **Redis cache** (cache-aside) + **invalidation** on category changes |
| Indexes were added "because it felt right" | Some are never used, and **every index slows every write** | Prove each index with `explain` and `$indexStats`; drop the rest |
| "It feels slow" | Nobody knows how slow, or whether a change helped | **Measure**: p50/p95 with a load test, before and after every change |

**The rule for this whole phase: measure first, change one thing, measure again.** A change you can't measure is a guess.

**Scope:** a big seed, measuring tools (load test, `explain`, slow-query log, query counting), indexes by the ESR rule, keyset pagination, denormalized price/stock fields kept in sync, text search, Redis caching with invalidation, and removing useless indexes. Not in scope: sharding, read replicas, Elasticsearch (we'll discuss when you'd need them).

---

## Order of work

```
Step 0  Branch, big seed, load-test tool, baseline numbers       ~1 day
Step 1  Reading explain(): COLLSCAN, IXSCAN, docs examined        ~half day
Step 2  Tests that lock in index usage (explain in e2e)           ~half day
Step 3  Indexes for the real queries (ESR rule)                   ~1 day
Step 4  Keyset (cursor) pagination for the storefront             ~1 day
Step 5  Denormalize minPrice / maxPrice / inStock onto products   ~1.5 days
Step 6  Search: text index, normalization (Arabic too)            ~1 day
Step 7  Counting queries per request (N+1 hunting)                ~half day
Step 8  Redis cache: category tree + product page, invalidation   ~1.5 days
Step 9  The cost of indexes: $indexStats, drop the unused ones    ~half day
Step 10 Final load test and a performance budget                  ~half day
```

Same rule as always: **test first, watch it fail, then make it pass.** Here, the "tests" also include numbers: each step records its p95 before and after in the "What actually happened" section.

---

## Step 0: Branch, big seed, load test, baseline

```bash
git checkout master && git pull
git checkout -b phase-6/performance
npm run db:up && npm run test:e2e      # green before you start
npm i -D autocannon
```

### A big, realistic seed
`npm run seed` already takes `SEED_PRODUCTS`. Run it with **100,000** (about 300,000 variants, 3 per product):

```bash
SEED_PRODUCTS=100000 npm run seed
```

Check it's realistic, or the numbers lie:
- Products spread over **all** categories, a few brands with many products (real catalogs are skewed).
- Varied prices, some discounts, ~10% out of stock, ~5% drafts.
- `createdAt` spread over 2 years (sorting by date must have something to sort).

If the seed takes too long, measure **it** too: batched `insertMany` is already used; check the batch size.

### Load test
A small script in `bench/` (committed), using autocannon against the **built** app (`npm run build && npm run start:prod`, never the watch mode: it's slower and noisy):

```bash
node bench/storefront.mjs          # 30 s per scenario, 20 connections
```

Scenarios (the requests the shopper app really makes):
1. `GET /store/products` (first page, newest first)
2. `GET /store/products?category=<id>`
3. `GET /store/products?minPrice=10000&maxPrice=50000&inStock=true`
4. `GET /store/products?search=mug`
5. `GET /store/products?page=2000`
6. `GET /store/products/<slug>`
7. `GET /store/categories/tree`

Record **requests/second, p50, p95, p99** for each in a table in the guide. That's the baseline every later step is compared to.

> **Why p95 and not the average?** An average hides the slow requests. p95 = "95% of requests were faster than this". The unlucky 5% are real customers, and on a phone network they're the ones who leave.

---

## Step 1: Reading `explain()`

For each scenario, run the **same query** in `mongosh` (or from code) with:

```js
db.products.find({ status: 'published', category: ObjectId('…') })
  .sort({ createdAt: -1 }).limit(20)
  .explain('executionStats')
```

What to look at:

| Field | Meaning | Good | Bad |
|---|---|---|---|
| `winningPlan.stage` (and its inputs) | How MongoDB found the documents | `IXSCAN` → `FETCH` | `COLLSCAN` (reads the whole collection) |
| `SORT` stage | Sorting in memory | absent (the index gives the order) | present: an in-memory sort, limited to 100 MB |
| `totalKeysExamined` | Index entries read | ≈ `nReturned` | thousands for 20 results |
| `totalDocsExamined` | Documents read | ≈ `nReturned` | ≫ `nReturned` |
| `executionTimeMillis` | Time on the server | small | grows with the collection |

Aggregations: `db.products.explain('executionStats').aggregate([...])`. A `$lookup` shows how many documents it read from the joined collection.

Also turn on the **slow query log** in development:
```js
db.setProfilingLevel(1, { slowms: 50 })   // log queries slower than 50 ms
db.system.profile.find().sort({ ts: -1 }).limit(5)
```

### Task
Fill a table: for each scenario, the plan (`COLLSCAN`/`IXSCAN`), keys examined, docs examined, time. You'll find at least: a `COLLSCAN` for the regex search, a huge `$lookup` for the price filter, and a `skip` reading thousands of keys.

---

## Step 2: Tests that lock in index usage

Indexes get dropped by accident, and queries change shape. A test can fail when that happens:

```ts
// test/utils/explain.ts
export async function planOf(model, filter, sort, limit = 20) {
  const plan = await model.find(filter).sort(sort).limit(limit).explain('executionStats');
  return {
    stages: stagesOf(plan.queryPlanner.winningPlan),   // ['LIMIT','FETCH','IXSCAN']
    indexName: indexNameOf(plan.queryPlanner.winningPlan),
    docsExamined: plan.executionStats.totalDocsExamined,
  };
}

it('the category page uses an index and never sorts in memory', async () => {
  const plan = await planOf(products, { status: 'published', category }, { createdAt: -1, _id: -1 });
  expect(plan.stages).not.toContain('COLLSCAN');
  expect(plan.stages).not.toContain('SORT');
});
```

The test database is small, and with few documents MongoDB may still pick a plan you didn't expect. Use `hint()`-free assertions about **what must not happen** (`COLLSCAN`, in-memory `SORT`), and insert a few hundred documents in that test so the planner has a reason to choose.

---

## Step 3: Indexes for the real queries (the ESR rule)

A compound index is a sorted list of keys, like a phone book sorted by (city, last name, first name). The **order of fields** decides which queries it can serve. The **ESR rule** gives the order:

1. **E**quality fields first (`status = 'published'`, `category = X`)
2. then the **S**ort field (`createdAt: -1`)
3. then **R**ange fields (`price >= 100`, `createdAt > …`)

Why: after the equality fields, the matching entries are **already in sort order**, so MongoDB reads exactly the first 20 and stops. A range field before the sort field breaks the order and forces an in-memory sort.

The storefront's main query, `status = published [, category = X] sort createdAt desc`:

```ts
ProductSchema.index({ status: 1, category: 1, createdAt: -1, _id: -1 });
ProductSchema.index({ status: 1, createdAt: -1, _id: -1 }); // no category filter
```

(`_id` is the tie-breaker for keyset pagination in Step 4.)

### Review the existing indexes
For each, find the query that uses it, or prove nobody does:

| Index | Question |
|---|---|
| `products {category, brand, status}` | `status` is the field every storefront query has, and it's **last**. Does any query use this? |
| `products {name: 1}` | The search uses a case-insensitive `$regex`: it can't use this index. Used by anything else? |
| `products.brand` (single) | The brand filter is `^brand$` with `'i'`: same problem |
| `product_variants {product, price, stock, isActive}` | The variants of one product are found by `product` alone; does anything filter by price **inside** a product? (The roadmap asks you to prove it either way.) |
| `inventory_movements.variant` | The movement history sorts by `createdAt`: would `{variant, createdAt}` remove a `SORT`? |

Each change gets a line in "What actually happened" with the `explain` numbers before and after.

*In MySQL:* the same rule applies to B-tree indexes ("leftmost prefix"), and `EXPLAIN` shows `type: ALL` for a full scan and `Using filesort` for an in-memory sort.

---

## Step 4: Keyset (cursor) pagination

`skip(n)` doesn't jump: it walks n entries and throws them away. Page 5,000 reads 100,000 entries to return 20. Also, if a product is added while the user scrolls, `skip` pages **shift**: they see one item twice or miss one.

Keyset pagination says "give me 20 items **after this one**":

```
first page:  sort {createdAt:-1, _id:-1}, limit 21          (21: to know if there's more)
next page:   filter { $or: [ { createdAt: { $lt: c } },
                             { createdAt: c, _id: { $lt: id } } ] }
cursor:      base64url(JSON.stringify({ c: createdAt, id: _id }))   (opaque to clients)
```

- `_id` is the **tie-breaker**: two products created in the same millisecond still have one order.
- The cursor is **opaque** (the app never builds or parses it), so we can change its contents later.
- Validate it: a tampered cursor is a `400 INVALID_CURSOR`, never a server error.
- No total count: `{ data, nextCursor, hasMore }`. Infinite scroll doesn't need "page 3 of 5,000", and counting 100k documents on every request is exactly the cost we're removing.

**Keep `page` working for the admin dashboard** (it needs "page 3 of 12" and its lists are small). The storefront gets cursors.

### Backward compatibility (a mobile-app lesson)
Old versions of the Flutter app will stay on phones for months. So the storefront keeps accepting `page` **and** adds `after`; the response gains `nextCursor` and `hasMore` while keeping the old fields for now. Removing `page` later is a planned, announced change (versioning comes in Phase 12).

### Tests
- Walk all pages with cursors: every product appears **exactly once**, in order, even with identical `createdAt` values.
- A product created while walking doesn't shift or duplicate the pages already seen.
- Garbage cursor → `400 INVALID_CURSOR`.
- `explain`: the next-page query is an `IXSCAN` with docs examined ≈ 21.

---

## Step 5: Denormalize price and stock onto the product

The price filter is slow because **the data it filters on lives in another collection**. The fix is a classic one in document databases: copy what you need to query **onto the product**.

```ts
// on Product
minPrice: number;   // lowest EFFECTIVE price (after discounts) among active variants
maxPrice: number;
inStock: boolean;   // at least one active variant with stock > 0
hasDiscount: boolean;
```

Indexes (ESR again): `{ status: 1, category: 1, inStock: 1, createdAt: -1, _id: -1 }` for "in stock in this category", and the price range goes **after** the sort field.

### The hard part: keeping copies in sync
Every copy can go stale. Write down **every** place that changes what the summary depends on:
- variant created / updated / deactivated / deleted
- product discount changed
- stock changes: checkout, cancel, deadline release, late-payment re-reserve, admin adjustment, refunds

Rules:
1. Recompute the summary **in the same transaction** as the change (one `ProductSummaryService.refresh(productId, session)` used everywhere, never inline copies of the logic).
2. Stock changes are the hot path (every checkout). Only `inStock` can change there, and only when stock crosses 0: update it **only on the crossing** (the same trick as the low-stock alert in Phase 5).
3. A **backfill migration** fills the fields for existing products (in batches, resumable).
4. A **nightly consistency job** (Phase 5's maintenance queue) recomputes a sample (or everything) and logs every mismatch. If it ever finds one, there's a write path you missed.

*Trade-off to understand:* we make writes a bit slower and more complex to make the most common read fast. That's usually right for a shop (many more reads than writes), but it's a decision, not a free win.

### Tests
- Every write path above updates the summary (one test each).
- The consistency job finds a mismatch you create by hand.
- The price filter returns the same products as before (compare old and new query on the same data), and `explain` shows no `$lookup` over variants.

---

## Step 6: Search

`$regex` with `'i'` can't use an index, and an unanchored regex (`/mug/`) can't either. Options:

| Option | Good at | Limits |
|---|---|---|
| **Text index** (`{ name: 'text', brand: 'text', description: 'text' }` with weights) | Words anywhere, relevance score, stop words, stemming (for supported languages) | One per collection; whole words only (no "mu" → "mug"); can't combine with every sort |
| **Prefix search** on a normalized field (`searchName: 'blue mug'`, regex `^blue mu`) | Search-as-you-type; uses a normal index | Only matches the start |
| **Atlas Search / Elasticsearch / Meilisearch** | Typos, synonyms, facets, ranking, any language | Another system to run and keep in sync (the outbox pattern again!) |

Plan: a text index for "search results", a prefix index for "suggestions while typing", and know the signal for a search engine (typo tolerance, facets, ranking rules the business wants to tune).

### Arabic
Egyptian shoppers will type Arabic. MongoDB's text index doesn't stem Arabic, so:
- set the index's `default_language: 'none'` (no stemming, no stop words) for Arabic text,
- **normalize** before indexing and before searching: remove diacritics (تشكيل), unify alef forms (أ إ آ → ا), ى → ي, ة → ه, and lowercase Latin letters.
- Store the normalized text in a separate field (`searchText`) kept in sync like Step 5's fields.

### Tests
- "mug" finds "Blue Mug" and "MUGS"? (decide: stemming yes/no, and test the decision).
- Arabic: "اكواب" finds "أكواب" (alef forms), with or without diacritics.
- `explain`: `TEXT_MATCH` / `IXSCAN`, never `COLLSCAN`.

---

## Step 7: Counting queries per request (N+1 hunting)

"N+1" = one query for a list, then one more **per item** (20 products → 21 queries). Mongoose's `populate` is batched (one `$in` per path), and most of our code already batches with `$in`: so **prove** it instead of assuming.

```ts
// test/utils/query-counter.ts
mongoose.set('debug', (collection, method) => counter.push(`${collection}.${method}`));
```

```ts
it('the product list makes a fixed number of queries, whatever the page size', async () => {
  const q10 = await countQueries(() => http().get('/store/products?limit=10'));
  const q50 = await countQueries(() => http().get('/store/products?limit=50'));
  expect(q50).toBe(q10);            // N+1 would make this grow
});
```

Run it on: product list, product page, cart, checkout, my orders, admin order list. Fix whatever grows with N. Also check **what** each query reads: `.lean()` (no Mongoose documents to build) and projections (don't read `description` for a list) are free speed.

---

## Step 8: Redis cache

The category tree and a product page are read thousands of times between changes. **Cache-aside**:

```
read:   value = redis.get(key)
        if missing: value = load from Mongo; redis.set(key, value, 'EX', ttl)
        return value
write:  update Mongo (commit) → THEN delete the key  (the next read reloads it)
```

### The hard part: invalidation
- **Delete, don't update**, the key after a write: two concurrent writers updating the cache can leave the older value in it.
- **After the commit**, never before or inside the transaction (a rollback would leave the cache wrong, or a reader could reload the old value before the commit).
- What depends on what? The category tree changes when **any** category changes. A product page changes when the product, **any of its variants**, its stock (in-stock badge), or its category name changes. List every write path, like Step 5.
- A **TTL on everything** (e.g. 10 minutes) as a safety net: a missed invalidation heals itself.
- **Key versioning**: put a version in the key (`v1:category-tree`) so a deploy that changes the shape of the cached value doesn't read old shapes.

### Other traps
- **Stampede:** the key expires, 500 requests miss at once, and all hit Mongo. Fix: one request reloads (a short Redis lock, `SET NX PX`) while the others wait briefly or get the stale value.
- **Never cache per-user data under a shared key** (cart, prices for a logged-in B2B user, …). Cache only public data, or put the user id in the key.
- **Redis down ≠ app down:** a cache error must fall back to Mongo (and log), not fail the request.
- Measure the **hit rate**; a cache with a 5% hit rate is just extra latency.

### HTTP caching (bonus)
Public storefront responses can also be cached by the phone and by a CDN: `Cache-Control: public, max-age=60` and an `ETag` (the app sends `If-None-Match`, we answer `304 Not Modified` with no body). That saves the network, which matters most on mobile.

### Tests
- Second request for the tree makes **zero** Mongo queries (query counter from Step 7).
- Renaming a category: the next tree request shows the new name.
- Redis stopped (or a fake failing client): the request still works.
- Stampede: 50 concurrent requests on a cold key → one Mongo load.

---

## Step 9: The cost of indexes

Every index is updated on **every** insert/update of the fields it contains. More indexes = slower writes, more RAM (indexes should fit in memory), more disk.

```js
db.products.aggregate([{ $indexStats: {} }])   // accesses.ops per index since restart
```

1. Run the load test (Step 0 scenarios + a checkout scenario), then read `$indexStats`.
2. An index with `ops: 0` after a realistic load is a candidate to drop. **Check `unique` ones first**: they exist for correctness, not speed.
3. Measure the write cost: time 10,000 `insertMany` products with all indexes, then without the dropped ones.
4. Hide before you drop: `db.products.hideIndex('name_1')` makes the planner ignore it while keeping it; unhide instantly if something gets slow. Then drop it in the code (`syncIndexes` would recreate it otherwise).

---

## Step 10: Final load test and a performance budget

Run the Step 0 scenarios again on the same data and machine. The guide's table gets an "after" column. Then write down a **budget**, e.g.:

| Endpoint | p95 budget |
|---|---|
| `GET /store/products` (any filter, any page) | < 100 ms |
| `GET /store/products/:slug` | < 50 ms |
| `GET /store/categories/tree` | < 20 ms (cached) |
| `POST /checkout` | < 300 ms |

A budget turns "is it fast enough?" into a yes/no question, and a regression into a failing check (Phase 11 runs the load test in CI).

---

## Contract for the Flutter app

- `GET /store/products` accepts `after=<cursor>` (and still `page` for now). Response adds:
  ```json
  { "data": [...], "nextCursor": "eyJjIjoi…", "hasMore": true }
  ```
  Infinite scroll: request the first page without `after`, then pass `nextCursor` until `hasMore` is `false`. Treat the cursor as an opaque string: never build or change it.
- `400 INVALID_CURSOR`: restart from the first page.
- Search (`?search=`) now matches whole words, with Arabic letter variants and diacritics ignored. Suggestions while typing: the prefix endpoint (decided in Step 6).
- Responses may carry `ETag` / `Cache-Control`; Flutter's HTTP client can use them to skip downloading unchanged data.

---

## Common errors and what they mean

| Symptom | Cause | Fix |
|---|---|---|
| `explain` shows `COLLSCAN` | No index starts with the query's equality fields | Add one, ESR order |
| `SORT` stage / "Sort exceeded memory limit" | The index doesn't give the sort order (range field before the sort field, or wrong direction) | ESR: equality, **sort**, range |
| Index exists but isn't used | Case-insensitive or unanchored `$regex`; field order; a `$or` with an unindexed branch | Normalized field / text index; reorder; index every `$or` branch |
| Page 2 shows an item from page 1 | `skip` pagination while data changes, or a sort without a tie-breaker | Keyset pagination with `_id` tie-breaker |
| Price filter shows a product that has no variant in range | Denormalized fields stale | Recompute in the same transaction; the nightly consistency job finds missed paths |
| Old data after an update | Cache not invalidated, or invalidated before the commit | Delete the key after commit; TTL as a safety net |
| Mongo CPU spike every 10 minutes | Many keys expiring at once (stampede) | Jittered TTLs; single-flight reload |
| Writes got slower | Too many indexes | `$indexStats`, hide, then drop the unused ones |
| Benchmarks vary 30% between runs | Watch mode, other apps, cold cache, too short | Built app, 30 s+ runs, warm-up run first, same machine |

---

## Done checklist

- [ ] 100k-product seed; baseline p50/p95/p99 recorded for every scenario
- [ ] `explain` table (before/after) for every scenario; slow query log used
- [ ] Tests that fail on `COLLSCAN` / in-memory `SORT` for the main storefront queries
- [ ] Indexes follow ESR; every existing index justified or removed
- [ ] Storefront keyset pagination (`after`, `nextCursor`, `hasMore`); `page` still works; invalid cursor → 400
- [ ] `minPrice` / `maxPrice` / `inStock` / `hasDiscount` on products, updated in the same transaction on every write path; backfill migration; nightly consistency job
- [ ] Search on an index (text and/or prefix), Arabic normalization tested
- [ ] Query-count tests: no endpoint's query count grows with page size
- [ ] Redis cache for the category tree and product pages: invalidated after commit, TTL, stampede protection, works with Redis down
- [ ] `$indexStats` reviewed; unused indexes hidden, then dropped; write cost measured
- [ ] Final load test, performance budget written down
- [ ] `docs/11-performance.md` written; Flutter contract shared
- [ ] PR merged into `master`

## Concepts you should be able to explain after this phase

- Why averages lie, and what p50 / p95 / p99 mean
- Reading an `explain` plan: `COLLSCAN` vs `IXSCAN`, keys vs docs examined, in-memory `SORT`
- How a compound index is ordered, and the ESR rule (and the MySQL "leftmost prefix" equivalent)
- Why `skip` gets slower page by page, and how keyset pagination works (and why it needs a tie-breaker)
- Denormalization: the read/write trade-off, and how to keep copies correct
- Why `$regex` with `'i'` can't use an index; text indexes vs prefix search vs a search engine
- N+1 queries, and how to prove they're gone
- Cache-aside, invalidation after commit, TTLs, stampedes, and what must never be cached under a shared key
- Why every index costs something on writes, and how to find the ones you don't need
