# Performance: indexes, paging, search, cache (Phase 6)

How the catalog stays fast with 100,000 products, and how we check that it does. Guide, with every measurement: [phase-6-performance.md](./phase-6-performance.md).

## Where the code is

| Path | What |
|------|------|
| [`src/products/schemas/product.schema.ts`](../src/products/schemas/product.schema.ts) | The product indexes, each with the query it serves (ESR order) |
| [`src/common/pagination/cursor.ts`](../src/common/pagination/cursor.ts) | Cursor pagination: `encodeCursor` / `decodeCursor` (400 `INVALID_CURSOR`), `cursorFilter`, `NEWEST_FIRST`, `toCursorPage` (the "limit + 1" trick) |
| [`src/products/product-summary.ts`](../src/products/product-summary.ts) | `computeProductSummary()`: `minPrice`, `maxPrice`, `inStock`, `hasDiscount`, `choices` from a product's variants |
| [`src/products/product-summary.service.ts`](../src/products/product-summary.service.ts) | `refresh()` (in the same transaction as the change), `afterStockChange()`, nightly `checkAll()`. Also deletes the cached product page |
| [`src/common/text/search-text.ts`](../src/common/text/search-text.ts) | `normalizeSearchText()`: lowercase, Arabic vowel marks and tatweel removed, أ إ آ ٱ → ا, ى → ي, ة → ه |
| [`src/cache/cache.service.ts`](../src/cache/cache.service.ts) | Redis cache-aside: `getOrBuild()` (TTL ±10%, one rebuild at a time), `invalidate()` (after the commit), `invalidatePrefix()`. Redis errors → ask MongoDB |
| [`src/cache/cache.module.ts`](../src/cache/cache.module.ts) | The cache's own fail-fast Redis connection (`CACHE_REDIS`) |
| [`src/database/migrations/`](../src/database/migrations) | `migrate:product-summary`, `migrate:product-search-text`, `migrate:drop-unused-indexes`, `migrate:product-brand-key`, `migrate:product-choices` |
| [`bench/`](../bench) | `npm run bench` (autocannon load test, p50/p95/p99), `npm run bench:explain` (the plan of every database question), `npm run bench:filters` (the website's filters, with and without each index), `index-write-cost.mongosh.js`, and every result in `bench/results/` |

## Indexes

Products (each one used; the list is pinned by `test/query-plans.e2e-spec.ts`):

| Index | Serves |
|---|---|
| `{status, category, createdAt: -1, _id: -1}` | Category page, newest first |
| `{status, createdAt: -1, _id: -1}` | Product list, price filter, cursor pages, published count |
| `{createdAt: -1, _id: -1}` | Admin list (every status) |
| `{category, createdAt: -1, _id: -1}` | Admin list filtered by category |
| `{searchText: 'text'}`, `default_language: 'none'` | Search (whole words, all of them) |
| `{status, searchText}` | Suggestions (anchored prefix), English letters |
| `{status, searchTextAr}` | Suggestions, Arabic letters (website, Step 1) |
| `{status, brandKey, createdAt: -1, _id: -1}` | Brand filter (storefront; the admin list asks `status $in [all]` to use it too) |
| `{status, choices.sizeKey, createdAt: -1, _id: -1}` | Size and age filters (website, Step 2) |
| `{status, minPrice, _id: -1}` | Cheapest first; read from its other end, most expensive first (website) |
| `{slug}` unique | Product page; unique slugs |

Variants: `{product}` and `{sku}` (unique). Removed in Step 9 (unused): products `{status}`, `{category}`, `{brand}`, `{name}`, `{category, brand, status}`; variants `{product, price, stock, isActive}`.

**Before adding an index:** write the query's plan test first (`test/query-plans.e2e-spec.ts`), add the index in ESR order (equality fields, then the sort field, then ranges), and add it to the pinned list with the query it serves.

## Paging

- Storefront list: `?after=<cursor>` → `{ data, nextCursor, hasMore }`. A cursor holds the last item's `createdAt` and `_id`. The next page starts right after it, so page 2,000 reads 22 index entries, like page 1.
- `sort=price_asc` / `price_desc`: the same idea, but the cursor holds the price, the `_id` and the order it belongs to. With another order it is a 400 `INVALID_CURSOR`. If a price changes while somebody scrolls, that product can appear twice or be skipped.
- `?page=N` still works for old app versions (the old `skip`, with a total count). `page` + `after` together → 400 `INVALID_PAGINATION`.
- Admin lists keep `page` and the total.

## Price, stock and discount on the product

`minPrice` / `maxPrice` (the "from" price **after** discount, active variants only), `inStock` and `hasDiscount` are copies. They're updated in the **same transaction** as every change to a product, a variant or the stock (crossing zero). A job at 03:30 (`check-product-summaries`) recomputes them all and logs any it had to fix. A logged fix means a write path forgot to call `refresh()`.

## Search

- `?search=` → text index on `searchText` (the cleaned words of both names, English and Arabic). Whole words, all of them must match. No stemming: `mugs` doesn't find `mug`.
- `GET /store/products/suggest?q=` → up to 10 `{ id, name, nameAr, slug, coverImage, minPrice }` whose cleaned name **starts with** `q`. With Arabic letters in `q`, both `nameAr` and `name` are searched (products made before `nameAr` may have an Arabic `name`).
- Arabic: ignores vowel marks, tatweel, alef forms, ى/ي and ة/ه, on both sides.
- Cost: grows with the number of matches, not with the size of the shop. A word nobody has costs nothing.
- `?brand=` matches `brandKey` (the brand cleaned the same way) **exactly**: whole brand, any case, Arabic variants ignored. A brand nobody has reads nothing.

## Cache (Redis)

| Key | TTL | Deleted when |
|---|---|---|
| `{QUEUE_PREFIX}:cache:option-lists` | 10 min ±10% | Any change to a size or a color (the product pages go too) |
| `{QUEUE_PREFIX}:cache:store-numbers:<hash of the filters>` | 60 s ±10% | Never: it expires. Almost every sale could change a number |
| `{QUEUE_PREFIX}:cache:categories:tree` | 10 min ±10% | Any category create, update or delete |
| `{QUEUE_PREFIX}:cache:product:<slug>` | 10 min ±10% | `ProductSummaryService.refresh()` (every product, variant and stock-crossing-zero change), the old slug on a slug change, every product page on any category change, the nightly fix |

Rules: only answers that are the same for everyone (never a cart or an order); save in MongoDB first, then delete the note, after the commit; never cache a 404. If Redis is down, every request asks MongoDB, with at most one warning in the log every 10 s.

## The website's filters (Step 2)

Measured with `npm run bench:filters`: 100,000 made-up products (about 80,000 published) in a throwaway database, on a laptop, one request at a time, 9 times each. All numbers: [`bench/results/filters.json`](../bench/results/filters.json).

**The list** (20 products). "Read" is how many products MongoDB opened:

| Filters | No new index | With the size index |
|---|---|---|
| One size | read 70, 3.3 ms | read 21, 2.9 ms |
| Size + color + in stock | read 872, 4.6 ms | read 317, 3.7 ms |
| Main category + size | read 60, 3.2 ms | read 107, 3.1 ms |
| Six filters, few found | read 79,884, 95 ms (p95 318) | read 10,000, 17 ms (p95 92) |
| Size, no color, few found | read 79,884, 113 ms (p95 317) | read 10,000, 22 ms (p95 105) |
| Nothing found | read 79,884, 88 ms (p95 262) | read 10,000, 17 ms (p95 94) |
| A rare color, no size | read 11,865, 20 ms (p95 101) | the same (p95 109) |

Common filters were fast already: walking the newest products finds 20 matches soon. The slow case is **few matches**: then MongoDB reads the whole shop. The size index makes it read one size.

**One index, not three.** Each index is one more thing to update on every save:

| Candidate | Size | Saving 3,000 products (137 ms without) | Decision |
|---|---|---|---|
| `choices.sizeKey` | 11.3 MB | 180 ms | **Added.** Parents choose by size or age first, and it brings the slow lists to about the 100 ms goal |
| `choices.colorKey` | 3.8 MB | 154 ms | No. It helps only when a color is picked; without one the slow list stays at 367 ms |
| size + color + stock in one | 17.6 MB | 243 ms | No. The fastest list, but the most expensive save, and every sold-out size would change it |

**The numbers** read every matching product; no index avoids that, because every one must be counted:

| Filters | 100,000 products | 3,000 products |
|---|---|---|
| None | 736 ms | 27 ms |
| Main category | 142 ms | 6 ms |
| Size + color + in stock | 285 ms (202 with the size index) | 9 ms |
| Main category + size + girl | 82 ms | 4 ms |

So they are kept in Redis for a minute: one visitor pays, the others get the note. If the shop ever has tens of thousands of products, this is the first place to look.

## Sorting by price (website)

Measured with `BENCH_PART=sort npm run bench:filters`, the same made-up shop. All numbers: [`bench/results/sort.json`](../bench/results/sort.json).

| Cheapest first | Without an index | With `{status, minPrice, _id: -1}` |
|---|---|---|
| Whole shop | read 79,884, 89 ms (p95 306) | read 21, 3 ms (p95 4) |
| Halfway down the list | read 79,884, 88 ms (p95 290) | read 21, 3 ms (p95 4) |
| Main category | read 13,413, 28 ms (p95 139) | read 87, 3 ms (p95 6) |
| Small category | read 1,690, 7 ms (p95 19) | read 966, 5 ms (p95 19) |
| One size | read 29,905, 58 ms (p95 299) | read 48, 3 ms (p95 4) |
| Girl + winter + in stock | read 79,884, 109 ms (p95 335) | read 64, 3 ms (p95 5) |
| A rare color | read 79,884, 102 ms (p95 331) | read 11,307, 31 ms (p95 125) |
| Nothing found | read 159,768, 175 ms (p95 396) | read 79,884, 134 ms (p95 142) |

The index is 2.2 MB, and saving 3,000 products goes from 190 to 204 ms. **Added.** A second one with the category in it (2.5 MB, 228 ms) helps only category pages, which are at 3 to 5 ms already: **no**.

"Nothing found" stays the slow case: MongoDB reads the whole shop to be sure. The numbers beside the choices keep it rare: the website can switch off a choice that would show 0.

## Speed goals (p95, 20 connections, 100,000 products)

| Request | Goal | Measured (Step 10) |
|---|---|---|
| Product list (first page, category, price, cursor) | < 100 ms | 42–48 ms |
| Search results | < 250 ms | 159 ms |
| Suggestions; searches with few matches | < 20 ms | 5–6 ms |
| Product page | < 50 ms | 1.7 ms (cache) |
| Category tree | < 20 ms | 2 ms |
| Checkout | < 300 ms | not measured under load yet (Phase 11) |

To measure: `npm run build`, `APP_ROLE=api npm run start:prod`, then `npm run bench` (`BENCH_ONLY=list,search`, `BENCH_DURATION`, `BENCH_CONNECTIONS`, `BENCH_OUT`) and `npm run bench:explain`. Compare A and B back to back: runs minutes apart on a laptop differ by several ms.

## Tests that guard it

| Test | Fails when |
|---|---|
| `test/query-plans.e2e-spec.ts` | A main query does a full scan, sorts in memory, reads far more than one page, or the index list changes |
| `test/query-count.e2e-spec.ts` | A request asks more database questions for a longer list (N+1) |
| `test/product-summary.e2e-spec.ts` | A write path leaves `minPrice` / `inStock`... out of date |
| `test/storefront-cursor.e2e-spec.ts`, `test/storefront-search.e2e-spec.ts` | Paging or search contracts break |
| `test/storefront-filter-numbers.e2e-spec.ts` | A number beside a filter is not what the list shows after picking it |
| `test/product-choices.e2e-spec.ts` | A write path leaves the copied sizes and colors out of date |
| `test/cache.e2e-spec.ts` | A cached answer stays stale after a change, the stampede lock fails, or the app fails without Redis |

## Flutter contract

- **Endless scrolling:** first request without `after`. Then send the `nextCursor` you got, until `hasMore` is `false`. A cursor is a black box: never build or change it. On `400 INVALID_CURSOR`, start again from the first page.
- **Search** finds whole words (all of them), and ignores Arabic letter variants and vowel marks. **`brand`** must be the whole brand, in any case. For "as you type", call `/store/products/suggest?q=` (wait about 250 ms after the last key press).
- **List items** carry `minPrice`, `maxPrice`, `inStock` and `hasDiscount`: show "from {minPrice}" without loading variants.
- **Not done:** `ETag` / `Cache-Control` headers (the phone asking "has this changed?" and getting `304`). Planned for later.
