# Phase 6: Making the app fast

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 5](./phase-5-background-jobs.md) merged.

This guide is written for someone **learning** backend. Every new word is explained the first time it appears, and there is a **word list** right below. If a sentence still doesn't make sense, that's a bug in this guide: ask, and we fix the guide.

---

## Words you will meet (read this first)

| Word | What it means, in plain words |
|---|---|
| **Performance** | How fast the app answers, and how many users it can handle at the same time. |
| **Latency** | The time one request takes, from "the phone asks" to "the phone gets the answer". Measured in milliseconds (ms). 1,000 ms = 1 second. |
| **Load test** | A program that sends many requests to our app at the same time, like 20 phones using it nonstop, and measures how fast the answers come back. |
| **p50, p95, p99** | Ways to describe "how fast", explained in Step 0. p95 = "95 out of 100 requests were faster than this number". |
| **Query** | A question we ask the database, like "give me 20 published products, newest first". |
| **Collection** | A MongoDB "table": `products`, `orders`, `users`... |
| **Document** | One item in a collection: one product, one order. |
| **Index** | A sorted list that helps the database find things fast, like the index at the back of a book. Explained in Step 1. |
| **Full scan (COLLSCAN)** | The database reads **every** document in the collection to answer the question. Slow when the collection is big. |
| **Index scan (IXSCAN)** | The database uses an index to jump to the right documents. Fast. |
| **`explain()`** | A MongoDB feature: instead of running a query, it tells you **how** it would run it (full scan or index, how many documents it read). Like asking a taxi driver "which route will you take?" |
| **Pagination** | Giving a long list in small pieces ("pages"), 20 products at a time. |
| **Cursor (in pagination)** | A bookmark: "continue after this product". Explained in Step 4. |
| **Denormalize** | Saving a **copy** of some data in a second place so reading it is faster. Explained in Step 5. |
| **Cache** | A fast memory where we keep answers we already computed, so we don't compute them again. Explained in Step 8. |
| **Redis** | The fast in-memory database we already run (Phase 5 uses it for queues). We'll also use it as our cache. |
| **Invalidate (a cache)** | Throw away a saved answer because the real data changed and the saved one is now wrong. |
| **TTL (time to live)** | An expiry time. "Keep this for 10 minutes, then delete it." |
| **N+1 problem** | Asking the database once for a list, then once more **for each item** in it. 20 items = 21 questions instead of 2. Explained in Step 7. |
| **Seed** | A script that fills the database with fake data for development (`npm run seed`). |

---

## Why this phase exists

Right now our database has about **1,000 products**. With so few, every request feels instant, even when the code does things the slow way. A real shop can have **100,000 products**. Then the slow ways become very visible.

A simple example. Imagine finding a word in a book:
- In a **10-page** booklet, you can read every page. It takes 10 seconds. Fine.
- In a **10,000-page** encyclopedia, reading every page takes days. You need the **index** at the back.

Our code sometimes "reads every page". With 1,000 products nobody notices. With 100,000 products, a request takes seconds instead of milliseconds.

Here are the real slow spots I found in our code today:

| Where | What our code does today | Why it becomes slow with 100,000 products |
|---|---|---|
| Filter by price (`?minPrice=...`) | For **every** product, it loads **all** its variants, then checks the prices | About 300,000 variants are read for one request |
| Search (`?search=mug`) | Uses `$regex` with "ignore upper/lower case" | MongoDB can't use an index for this, so it reads all 100,000 products |
| Far pages (`?page=5000`) | Uses `skip(...)`, which means "jump over the first 99,980 products" | The database can't really jump: it walks over all 99,980 first |
| Every list | Counts all matching products to show "page 1 of 5,000" | Counting 100,000 items on every single request |
| Category tree | Rebuilds the tree from the database on every request | The same answer computed again and again, thousands of times a minute |
| Indexes | Some were added "just in case" | Indexes have a cost too (Step 9). Some may help no query at all |

**The rule for this whole phase:** first **measure** how slow something is, then change **one** thing, then **measure again**. If you change something and don't measure, you don't know if it helped. It's a guess.

---

## The steps

```
Step 0   Fill the database with 100,000 products, and measure the speed (the "before" numbers)
Step 1   Learn to read explain(): see HOW the database answers a question
Step 2   Write tests that fail if a query stops using an index
Step 3   Create the right indexes, in the right order
Step 4   A faster way to load "the next page" (cursors)
Step 5   Save price and stock on the product itself (copies), so filters are fast
Step 6   A search that uses an index (and works for Arabic)
Step 7   Count how many database questions each request asks
Step 8   Keep popular answers in Redis (a cache)
Step 9   Remove the indexes nobody uses
Step 10  Measure again (the "after" numbers) and write down our speed goals
```

Same habit as every phase: **write the test first, watch it fail, then make it pass.** In this phase we also write down numbers: the speed before and after each change.

---

## Step 0: A big database, and measuring the speed

### 0.1 Fill the database
Our seed script can already create many products. We run it with 100,000:

```bash
SEED_PRODUCTS=100000 npm run seed
```

The fake data must look like a **real** shop, otherwise our measurements lie. For example:
- Products spread over all categories, with a few popular brands that have many products (real shops are like that).
- Different prices, some discounts, some products out of stock, some drafts (not published).
- Products created over 2 years (so "newest first" has real work to do).

### 0.2 Measure the speed with a load test
We install **autocannon**, a small tool that acts like many phones calling our API at once:

```bash
npm i -D autocannon
```

We write a small script (`bench/storefront.mjs`) that calls the requests the shopper app really makes:

1. The first page of products, newest first
2. Products of one category
3. Products between two prices, in stock only
4. A search ("mug")
5. A far page (`?page=2000`)
6. One product's page
7. The category tree

Each request type runs for 30 seconds with 20 "phones" at the same time. We run it against the **built** app (`npm run build`, then `npm run start:prod`), not `start:dev`. The dev mode watches files and restarts, which makes the numbers jump around.

### 0.3 What p50, p95 and p99 mean
Imagine 100 requests, sorted from fastest to slowest:
- **p50** = the time of request number 50, the middle one. Half were faster, half were slower.
- **p95** = the time of request number 95. 95 out of 100 were faster than this.
- **p99** = request number 99. Only 1 in 100 was slower.

**Why not just the average?** Because one very slow request hides inside an average. Example: 99 requests take 10 ms, and 1 takes 5,000 ms. The average is about 60 ms, which looks fine. But one customer waited **5 seconds**. p99 shows that number; the average hides it. On a phone with a weak connection, those slow requests are the ones that make people close the app.

We write the "before" numbers in a table. Every later step adds "after" numbers to compare.

---

## Step 1: How the database finds things (indexes and `explain()`)

### 1.1 What an index is
Think of a phone book. It's **sorted by name**. To find "Mohamed Ali", you don't read every page: you open near "M", then go to "Mohamed". That's fast because the list is sorted.

A MongoDB index is the same idea: a **sorted list** of some field's values, and for each value, where the document is.

- Without an index on `category`, the question "products in category X?" means reading **all** 100,000 products and checking each one. That's a **full scan** (MongoDB calls it `COLLSCAN`, short for "collection scan").
- With an index on `category`, MongoDB jumps straight to the right part of the sorted list. That's an **index scan** (`IXSCAN`).

### 1.2 Asking MongoDB "how would you do this?"
`explain()` doesn't run the query for real. It tells you the **plan**. Like asking a taxi driver which route they'll take before you get in.

You can try it in `mongosh` (MongoDB's command line):

```js
db.products.find({ status: 'published' })
  .sort({ createdAt: -1 })
  .limit(20)
  .explain('executionStats')
```

The answer is long. Look for these few things:

| What to look at | Good sign | Bad sign |
|---|---|---|
| The plan's stages | `IXSCAN` (used an index) | `COLLSCAN` (read everything) |
| A `SORT` stage | Missing: the index was already in the right order | Present: MongoDB had to sort the results itself, in memory, which is slow and has a size limit |
| `totalDocsExamined` (documents read) | Close to the number returned (about 20) | Much bigger, like 100,000 to return 20 |
| `executionTimeMillis` | Small | Big, and grows as data grows |

### 1.3 The slow query log
MongoDB can write down every query slower than a number you choose:

```js
db.setProfilingLevel(1, { slowms: 50 })     // remember queries slower than 50 ms
db.system.profile.find().sort({ ts: -1 }).limit(5)   // show the last 5 slow ones
```

### Your task in this step
For each of the 7 requests from Step 0, fill a table: did it use an index or a full scan, how many documents it read, how long it took. You will find the slow spots from the table at the top.

---

## Step 2: Tests that catch a missing index

An index can disappear by accident. For example, someone deletes a line in a schema file, or changes a query so it no longer matches the index. The app still **works**, it just becomes slow, and nobody notices until customers complain.

So we write tests that look at the plan:

```ts
it('the category page uses an index and does not sort in memory', async () => {
  const plan = await planOf(products, { status: 'published', category }, { createdAt: -1 });
  expect(plan.stages).not.toContain('COLLSCAN');   // no full scan
  expect(plan.stages).not.toContain('SORT');       // no sorting in memory
});
```

`planOf` is a small helper we'll write: it runs `explain()` and returns the list of stages.

One detail: when a collection has very few documents, MongoDB sometimes decides a full scan is fine (reading 5 documents is fast anyway). So these tests insert a few hundred products first, to give MongoDB a reason to use the index.

---

## Step 3: Creating the right indexes

### 3.1 An index can have several fields
An index can sort by more than one field. A phone book is sorted by **city**, then **last name**, then **first name**. That's a "compound index" (an index made of several fields).

**The order matters.** This phone book is great for "people named Ali in Cairo". It's useless for "everyone named Ali in any city": Alis are spread over every city section.

### 3.2 The rule for the order: E, S, R
There's a well-known rule for choosing the order. It's called **ESR**:

1. **E = Equality** fields first. "Equals" conditions: `status = 'published'`, `category = X`.
2. **S = Sort** field next. The field we sort by: `createdAt` (newest first).
3. **R = Range** fields last. "Between / bigger than / smaller than": `price >= 100`.

**Why this order?** After MongoDB finds "published + category X" in the sorted index, those entries are **already sorted by date**. MongoDB just reads the first 20 and stops. Done.

If we put the price range before the date, the entries come grouped by price instead of by date. Then MongoDB must collect them all and sort them itself (the slow `SORT` stage from Step 1).

### 3.3 The indexes for our main page
Our product list asks: "published, maybe in category X, newest first". Following ESR:

```ts
ProductSchema.index({ status: 1, category: 1, createdAt: -1, _id: -1 });
ProductSchema.index({ status: 1, createdAt: -1, _id: -1 });   // when there's no category filter
```

- `1` means "sorted small to big", `-1` means "big to small" (newest first for dates).
- `_id` at the end breaks ties: two products created in the same millisecond still have a fixed order. Step 4 needs that.

### 3.4 Check the indexes we already have
Some indexes were added in earlier phases. For each one, we either find a query that uses it (proven with `explain`), or we plan to remove it (Step 9). Some questions to answer:

- `products {category, brand, status}`: every storefront query filters on `status`, but `status` is **last** here. Is this index used at all?
- `products {name}`: our search uses "ignore upper/lower case" `$regex`, which can't use this index. Does anything else use it?
- `product_variants {product, price, stock, isActive}`: we find a product's variants by `product` alone. Does any query need the other three fields? (The roadmap asks us to **prove** it either way.)

---

## Step 4: A faster "next page" (cursor pagination)

### 4.1 The problem with `page` and `skip`
Today, page 3 means: "skip the first 40 products, give me the next 20". That's `skip(40)`.

The database can't magically jump to product 41. It **walks** over products 1 to 40 and throws them away. For page 3, that's nothing. For page 5,000, it walks over 99,980 products to give you 20.

There's a second problem. Imagine you're on page 1 and a new product is added. Everything moves down by one. When you open page 2, the last product of page 1 shows up **again** at the top of page 2. You've seen it twice.

### 4.2 The fix: a bookmark
Instead of "skip 40", we say: **"give me the 20 products that come after this one"**.

It works like a bookmark in a book:
1. The first request returns 20 products, plus a **cursor**: a bookmark pointing at the 20th product.
2. The app sends that cursor with the next request: "continue after the bookmark".
3. The database uses the index to jump **directly** to the bookmark and reads the next 20. No walking. Page 5,000 is as fast as page 2.

What the bookmark contains: the 20th product's `createdAt` and `_id`. We pack it into a single string like `eyJjIjoiMjAyNi0x...` (the encoding is called base64). The app never needs to read what's inside. It just sends it back. That way we can change what's inside later without breaking the app.

If someone sends a broken or edited cursor, we answer `400 INVALID_CURSOR` (a clear error), never a server crash.

### 4.3 No "page 3 of 5,000" any more
To show "page 3 of 5,000", the server must **count** all matching products on every request, which is expensive. A shopping app with endless scrolling doesn't need that number. It only needs to know "is there more?". So the answer becomes:

```json
{ "data": [ ...20 products... ], "nextCursor": "eyJjIjoi...", "hasMore": true }
```

### 4.4 Don't break old versions of the app
People don't update their apps right away. An old version of our Flutter app may stay on phones for months, and it still sends `?page=2`. So:
- the storefront **keeps** accepting `page`, and **adds** `after=<cursor>`;
- the admin dashboard keeps normal pages (it needs "page 3 of 12", and its lists are small).

### Tests for this step
- Walk through all pages with cursors: every product appears **exactly once**, in the right order, even when several products have the same `createdAt`.
- Adding a product while walking doesn't make any product appear twice.
- A garbage cursor gives `400 INVALID_CURSOR`.

---

## Step 5: Saving price and stock on the product (copies)

### 5.1 Why the price filter is slow
Prices and stock live on **variants** (red/small, blue/large...), in another collection. To answer "products between 100 and 500 EGP, in stock", our code joins each product with all its variants, then checks them. With 300,000 variants, that's a lot of reading for each request.

### 5.2 The fix: keep a summary on the product
We add a few fields to each product, a **summary** of its variants:

```ts
minPrice: number;     // the cheapest active variant's price (after discount)
maxPrice: number;     // the most expensive one
inStock: boolean;     // true if at least one active variant has stock
hasDiscount: boolean; // true if the product or a variant has a discount
```

Now "products between 100 and 500, in stock" is a question about **products only**, and it can use an index. No joining with variants.

This idea, saving a copy of data in a second place to make reading faster, is called **denormalizing**. It's very common with MongoDB.

### 5.3 The hard part: copies must stay correct
A copy can become **wrong** (people say "stale" or "out of sync"). For example, a variant's price changes but the product's `minPrice` doesn't. Then the filter shows wrong results.

So we list **every** place in the code that changes prices, stock or variants:
- creating, editing, deactivating or deleting a variant;
- changing a product's discount;
- stock changes: checkout, cancel, the payment deadline job, late payments, admin stock adjustments, refunds.

And we follow these rules:
1. **One function** recomputes the summary: `ProductSummaryService.refresh(productId, session)`. Every place calls this same function. We never copy the logic around.
2. It runs **in the same transaction** as the change (a transaction = "all of it happens, or none of it", from Phase 1). Then the product and its summary can't disagree.
3. Checkout happens all the time, so we keep it cheap: `inStock` only changes when stock goes **from 1 to 0** (or from 0 up again). We update it only then. It's the same trick as the low-stock alert in Phase 5.
4. A **migration** (a one-time script) fills the new fields for all existing products.
5. A **nightly check job** (using Phase 5's queues) recomputes the summaries and logs any difference it finds. If it ever finds one, it means we forgot a place in our list.

**The trade-off:** writing becomes a bit slower and more complicated, so that reading becomes much faster. For a shop, that's usually worth it: people **look at** products far more often than prices change. But it's a choice with a cost, not free speed.

### Tests for this step
- One test per write path in the list: after it, the summary is correct.
- The nightly check finds a wrong summary that we break on purpose in the test.
- The new price filter returns the **same** products as the old one on the same data.

---

## Step 6: Search that uses an index

### 6.1 Why the current search is slow
Today, `?search=mug` uses `$regex` (a pattern search) with "ignore upper/lower case". MongoDB can't use an index for that. It checks the pattern against every product's name: a full scan.

### 6.2 Three ways to search
| Way | What it's good at | What it can't do |
|---|---|---|
| **Text index** (a special MongoDB index for words) | Finds products containing the words, anywhere in the name or description, and ranks the best matches first | Only whole words: "mu" won't find "mug" |
| **Prefix search** on a cleaned-up copy of the name | "Search as you type": "blue mu" finds "Blue Mug" | Only matches the **beginning** of the text |
| **A search engine** (Elasticsearch, Meilisearch, Atlas Search) | Spelling mistakes ("mgu" finds "mug"), synonyms, filters with counts | It's another server to run and keep up to date |

Our plan: a text index for the search results page, a prefix search for suggestions while typing, and knowing **when** we'd need a real search engine (when the business wants spelling-mistake tolerance or fine control over ranking).

### 6.3 Arabic
Egyptian customers will search in Arabic. Two problems:
- MongoDB's text index understands English word forms ("mugs" ≈ "mug"), but **not Arabic** ones. So for Arabic we turn that feature off (`default_language: 'none'`).
- The same Arabic word can be typed in different ways: أكواب / اكواب / إكواب, with or without تشكيل (the small vowel marks). A customer typing "اكواب" should still find "أكواب".

The fix is **normalizing**: cleaning the text into one standard form before saving it **and** before searching. Remove the vowel marks, write all forms of alef (أ إ آ) as ا, ى as ي, ة as ه, and make English letters lowercase. We save the cleaned text in a separate field (`searchText`) and search on that field.

### Tests for this step
- "mug" finds "Blue Mug".
- "اكواب" finds "أكواب", with or without vowel marks.
- `explain` shows the search uses an index, not a full scan.

---

## Step 7: Counting the database questions (N+1)

### 7.1 What N+1 means
Imagine showing 20 products, each with its category name. A slow way:
1. Ask the database for 20 products. (1 question)
2. For each product, ask for its category. (20 more questions)

That's **21 questions**: 1 for the list + 1 for **each** of the N items. Hence the name "N+1". Each question has a round trip to the database (sending it and waiting for the answer), so it adds up quickly.

The fast way: ask for the 20 products, collect their 20 category ids, then ask **once**: "give me all categories with these ids" (MongoDB's `$in`). That's 2 questions, whether the list has 20 items or 200.

### 7.2 Prove it, don't guess
Most of our code already uses the fast way. But "I think it's fine" isn't proof. Mongoose (our MongoDB library) can tell us about every query it sends. We use that to count them in a test:

```ts
it('the product list asks the same number of questions for 10 or 50 products', async () => {
  const for10 = await countQueries(() => http().get('/store/products?limit=10'));
  const for50 = await countQueries(() => http().get('/store/products?limit=50'));
  expect(for50).toBe(for10);   // with N+1, 50 products would mean many more questions
});
```

We run this on the product list, product page, cart, checkout, "my orders" and the admin orders list.

Two more free improvements while we look:
- `.lean()` gives plain JavaScript objects instead of full Mongoose documents, which is faster when we only read.
- A **projection** (choosing fields) like "don't load the long `description` for a list" means less data to read and send.

---

## Step 8: Keeping popular answers in Redis (a cache)

### 8.1 The idea
The category tree changes maybe once a week. But the app asks for it thousands of times a day, and every time we rebuild it from the database.

A **cache** is like a note on your desk. Someone asks "what's the Wi-Fi password?". The first time, you go look it up. Then you write it on a note. Next time, you just read the note. Much faster.

Our "note" lives in Redis, which keeps data in memory and answers in under a millisecond.

### 8.2 How it works ("cache-aside")
```
When someone READS:
   1. Look in Redis.
   2. Found it?  → answer with it. (fast)
   3. Not there? → build it from MongoDB, save it in Redis, then answer.

When an admin CHANGES a category:
   1. Save the change in MongoDB.
   2. THEN delete the note from Redis.
   3. The next reader won't find the note, so it rebuilds it with the new data.
```

### 8.3 The hard part: throwing away old notes at the right time
If the Wi-Fi password changes and you forget to update your note, you'll give everyone the wrong password. Same here: after a change, the cached answer is **wrong** until we delete it. Deleting it at the right moment is called **invalidating** the cache, and it's famously the hard part.

Rules:
- **Delete the note, don't rewrite it.** If two admins change things at the same time and both rewrite the note, the older version can end up winning. Deleting is always safe: the next reader rebuilds it from the real data.
- **Delete it after the change is saved**, not before. If we delete first, a reader can rebuild the note from the **old** data before our change is saved, and the wrong note comes back.
- **List what each note depends on.** The tree depends on **every** category. A product page depends on the product, its variants, its stock and its category's name. Any of those changes means deleting that note.
- **An expiry on every note** (TTL), for example 10 minutes. If we ever forget to delete one, it fixes itself after 10 minutes at most.

### 8.4 Three more traps
- **Everyone rebuilds at once.** When a popular note expires, 500 requests can arrive in the same second. All of them find nothing, and all 500 rebuild it from MongoDB at the same time. The fix: the first request takes a short "I'm rebuilding it" lock in Redis, and the others wait a moment for its result.
- **Never share personal data.** Only cache what is the same for everyone (the category tree, a public product page). A cart is different for each user. Storing it under a shared name could show one person's cart to someone else.
- **Redis down must not mean app down.** If Redis doesn't answer, we skip the cache and ask MongoDB directly (and write an error in the log). The app becomes a bit slower, not broken.

### Tests for this step
- The second request for the tree asks MongoDB **zero** questions (using Step 7's counter).
- After renaming a category, the next tree request shows the new name.
- With Redis stopped, the request still works.
- 50 requests at once on an empty cache → MongoDB is asked only once.

---

## Step 9: Indexes have a cost

An index makes **reading** faster, but every time a document is added or changed, MongoDB must also update every index on that collection. Like a book: adding a page means updating the index at the back too. So:
- more indexes = slower saving (checkout, admin edits, imports);
- indexes use memory, and they work best when they fit in RAM.

So we only keep the indexes that are actually used. How do we know?

```js
db.products.aggregate([{ $indexStats: {} }])
```

This shows, for each index, **how many times it was used** since MongoDB started. After running our load test, an index used **0** times is a candidate for removal.

Be careful with **unique** indexes (like "no two users with the same email"). They exist to keep data **correct**, not to be fast. Never remove those just because they look unused.

Safe way to remove an index:
1. **Hide** it first: `db.products.hideIndex('name_1')`. MongoDB ignores it, but it still exists. If something becomes slow, unhide it in one second.
2. If everything is fine, remove it from the schema file in the code. (If we only drop it in the database, Mongoose would create it again on the next start.)

---

## Step 10: Measure again, and set speed goals

We run the same load test as in Step 0, on the same data and the same computer. Now the table has "before" and "after" columns, and we can **see** what each change gave us.

Then we write down **speed goals** (a "performance budget"), for example:

| Request | p95 goal |
|---|---|
| Product list (any filter, any page) | under 100 ms |
| One product's page | under 50 ms |
| Category tree | under 20 ms (from the cache) |
| Checkout | under 300 ms |

With a goal, "is it fast enough?" becomes a yes/no question. Later (Phase 11), the load test can run automatically and warn us when a change makes the app slower than the goal.

---

## What changes for the Flutter app

- The product list accepts `after=<cursor>`, and still accepts `page` for old app versions. The answer adds two fields:
  ```json
  { "data": [...], "nextCursor": "eyJjIjoi...", "hasMore": true }
  ```
  For endless scrolling: the first request has no `after`. Then send the `nextCursor` you got, again and again, until `hasMore` is `false`. Treat the cursor as a black box: never build or change it.
- If the answer is `400 INVALID_CURSOR`, start again from the first page.
- Search finds whole words, and ignores Arabic letter variants and vowel marks.
- *(Not built in this phase; see `docs/11-performance.md`.)* Answers may include `ETag` and `Cache-Control` headers. They let the phone ask "has this changed?" and get a tiny "no, not changed" answer (`304`) instead of downloading everything again. That saves mobile data.

---

## When something goes wrong

| What you see | Why it happens | What to do |
|---|---|---|
| `explain` shows `COLLSCAN` | No index fits the question | Add one, using the ESR order |
| `explain` shows a `SORT` stage, or the error "Sort exceeded memory limit" | The index isn't in the order we sort by | ESR order: equality fields, then the sort field, then ranges |
| An index exists but isn't used | The query uses an "ignore case" `$regex`, or the field order doesn't fit | Use a cleaned-up field or a text index; fix the order |
| A product appears on page 1 and again on page 2 | `skip` pages shift when data changes, or the sort has no tie-breaker | Cursor pagination with `_id` as a tie-breaker |
| The price filter shows a wrong product | A summary copy (`minPrice`...) is out of date | Update it in the same transaction; the nightly check finds forgotten places |
| Old data still shown after a change | The cache note wasn't deleted, or was deleted too early | Delete it after the change is saved; TTL as a safety net |
| MongoDB suddenly gets very busy every 10 minutes | Many cache notes expire at the same moment, and everyone rebuilds | A small random part in each expiry; one rebuild at a time |
| Saving got slower | Too many indexes | Check `$indexStats`, hide, then remove unused ones |
| Load test numbers change a lot between runs | Dev mode, other apps running, too short a test | Use the built app, run 30+ seconds, do one warm-up run first |

---

## Done checklist

- [x] 100,000-product seed; "before" numbers (p50/p95/p99) written down for the 7 requests
- [x] A table of `explain` results (before/after) for the 7 requests
- [x] Tests that fail on a full scan or an in-memory sort, for the main product queries
- [x] Indexes follow ESR; every old index is either proven useful or removed
- [x] Cursor pagination (`after`, `nextCursor`, `hasMore`); `page` still works; bad cursor → 400
- [x] `minPrice` / `maxPrice` / `inStock` / `hasDiscount` on products, updated in the same transaction everywhere; migration; nightly check job
- [x] Search uses an index; Arabic variants tested
- [x] Query-count tests: no request asks more questions when the list is longer
- [x] Redis cache for the category tree and product pages: deleted after changes, TTL, one rebuild at a time, still works without Redis
- [x] `$indexStats` checked; unused indexes hidden, then removed; cost of saving measured
- [x] "After" load test and speed goals written down
- [x] `docs/11-performance.md` written; Flutter changes shared
- [ ] PR merged into `master`

## After this phase, you should be able to explain (in your own words)

- Why we measure p95 and not only the average
- What an index is, and how to read `explain()` (full scan vs index scan, documents read)
- Why the order of fields in an index matters (the ESR rule)
- Why far pages get slower with `skip`, and how a cursor (bookmark) fixes it
- What denormalizing means, what it costs, and how to keep the copies correct
- Why "ignore case" `$regex` can't use an index, and the three ways to search
- What N+1 is, and how to prove it's not happening
- How a cache works, when to delete its notes, and its three traps
- Why every index makes saving a little slower

---

## What actually happened

This section is filled in **while** we do the phase: real numbers from our own computer, and the surprises we met.

**The computer:** Apple M1, 8 GB RAM, Node 26, MongoDB 8.0 in Docker (OrbStack). The app was the **built** app (`npm run build`, then `APP_ROLE=api npm run start:prod`), so no background jobs were running and competing for the CPU.

### Step 0: the "before" numbers

**The data:** 100,000 products, 224,714 variants, 32 categories. The seed took 32 seconds.

**The test:** 20 connections ("phones") at the same time, 30 seconds per request, after a 5-second warm-up. Raw numbers: `bench/results/before.json`.

| Request | p50 | p95 | p99 | Requests per second | Errors |
|---|---|---|---|---|---|
| First page, newest first | 630 ms | 731 ms | 985 ms | 31 | 0 |
| One category | 46 ms | 62 ms | 70 ms | 429 | 0 |
| Price 100-500 EGP, in stock | **over 10 s** | **over 10 s** | **over 10 s** | 0 | all 120 timed out |
| Search "mug" | 6,109 ms | 7,839 ms | 9,882 ms | 2.4 | 14 timed out |
| Far page (`page=2000`) | 790 ms | 972 ms | 2,292 ms | 24 | 0 |
| One product page | 7 ms | 11 ms | 13 ms | 2,603 | 0 |
| Category tree | 7 ms | 10 ms | 12 ms | 2,639 | 0 |

**How to read this:** the product page and the category tree are fast. The product **list** is slow in every form except "one category". The price filter is completely broken under load.

**For comparison, the same test on the old 1,000-product database** (a short trial run): first page p95 was 43 ms, price filter 166 ms, search 57 ms. So 100 times more products made the first page about **17 times slower**, and the price filter went from slow to unusable. Same code, more data. That's exactly the "10-page booklet vs encyclopedia" problem from the top of this guide.

**Surprises:**

1. **The price filter never answered in time.** One price request alone takes about **1 second**. With 20 at the same time, they wait for each other, every one takes more than 10 seconds, and autocannon gives up (it stops waiting after 10 seconds). This is the `$lookup` that reads every product's variants.
2. **Search is fast alone, slow under load.** One search alone takes about 0.2 s. With 20 at the same time: 6 to 8 seconds. The "ignore case" `$regex` makes every request read all 100,000 products, so 20 searches at once means 2,000,000 product reads, all fighting for the same CPU.
3. **"One category" is 10 times faster than "all products".** You'd expect the opposite, because it's the same question plus a filter. Our guess: the category filter can use the existing `category` index and only has about 3,000 products to sort, while "all products" has no index for "newest first" and must sort about 80,000 products in memory. Step 1 (`explain`) will check this guess.
4. **A bug in our own test.** The first run said "one category" took 5 ms. Too good to be true: the script picked a **parent** category, and products only live in child categories, so the answer was an empty list. The category tree calls children `subCategories`, not `children`. We fixed the script and ran that row again. **Lesson:** when a number looks too good, check that the answer isn't empty.
5. **Disk space.** Free disk went from 2.9 GB to 1.6 GB after the seed, although MongoDB reports only about 170 MB (data + indexes + oplog). Docker's virtual disk grows and doesn't shrink by itself. Something to watch on a small disk.

### Step 1: how the database answers each request (the "before" plans)

**How we got this table:** instead of copying our queries by hand, the script `bench/explain.mjs` (`npm run bench:explain`) switches on MongoDB's **profiler** (a log of every database question), calls each request **once**, and reads the log. So these are the questions our code **really** asks. Raw data: `bench/results/explain-before.json`.

One request at a time (no load), 100,000 products:

| Request | Whole request | DB questions | Main query plan | Sort in memory? | Docs read to return 20 |
|---|---|---|---|---|---|
| First page, newest first | 61 ms | 4 | `IXSCAN { status: 1 }` | **yes** | **79,742** |
| One category | 14 ms | 4 | `IXSCAN { category, brand, status }` | yes | 3,377 |
| Price 100-500, in stock | **1,065 ms** | 1 (aggregate) | `IXSCAN { status: 1 }`, then `$lookup` | yes | **264,428** (products + their variants) |
| Search "mug" | 198 ms | 4 | `IXSCAN { slug }` + `IXSCAN { name }` | yes | 3,874 docs, but **200,000 index keys** |
| Far page (`page=2000`) | 95 ms | 4 | `IXSCAN { status: 1 }` | **yes** | **79,742** |
| One product page | 4 ms | 3 | `IXSCAN { slug: 1 }` | no | 1 |
| Category tree | 3 ms | 1 | `COLLSCAN` | yes | 32 |

Every product list asks **4 questions**: count the matches, find the 20 products, load their categories (one `$in`), load their variants (one `$in`). That's not N+1 (Step 7 will prove it with a test).

The full `explain()` of the main list query, in `mongosh`, shows the plan as three stages, read from the bottom up:

```
IXSCAN  (walk the status index: 79,742 "published" entries)
  → FETCH (load all 79,742 products)
    → SORT  (sort them all by createdAt, in memory, keep the first 20)
```

**What we learned (and what surprised us):**

1. **`IXSCAN` does not mean fast.** The guide said to look for `COLLSCAN`, and we found almost none. But the main list "uses an index" and still reads 79,742 products to return 20. The `status` index barely helps: 80% of products are published, so "find the published ones" is almost "find all of them". **The real number to watch is "docs read" compared to "returned"**: 79,742 read for 20 returned is a terrible ratio, index or not.
2. **The real enemy is the `SORT` stage.** No index is sorted by `createdAt`, so MongoDB loads every published product and sorts them itself, on **every** request. That's why the first page is slow. Step 3's ESR index (`status, createdAt`) is the fix: the index is already in date order, so MongoDB reads 20 entries and stops.
3. **The far page isn't slower because of `skip` (yet).** We expected `page=2000` to be much slower than page 1 because of `skip`. It's only a bit slower (95 vs 61 ms), because **both** sort all 79,742 products first, and that hides the cost of skipping. Once Step 3 removes the sort, `skip` becomes the slow part, and Step 4 (cursors) will fix it.
4. **Surprise #3 from Step 0 is explained.** "One category" uses the old `{ category, brand, status }` index. Its first field is `category`, so MongoDB only reads that category's 3,377 products, and sorting 3,377 is much cheaper than sorting 79,742. Our guess was right, and now we've proved it.
5. **Search reads every index key.** The `name` and `slug` indexes **are** used, but an "ignore case, anywhere in the text" `$regex` can't jump to a spot in a sorted list. So MongoDB walks **all** 100,000 keys of **both** indexes (200,000 keys) and tests the pattern on each one. And the count question reads 79,742 more documents. Search does the slow work twice.
6. **The price filter reads a quarter of a million documents.** 79,742 published products, plus about 184,000 variants pulled in by `$lookup`, all to return 20. One request takes 1 second. That's why 20 at once all timed out in Step 0.
7. **The category tree does a full scan, and that's fine.** `COLLSCAN` on 32 categories reads 32 documents in under 1 ms. **A full scan is only a problem when the collection is big.** No index needed here. Step 8's cache is about not repeating the work, not about speed.

**The slow query log (1.3):** we set `db.setProfilingLevel(1, { slowms: 50 })`, ran a short load test (5 connections, 5 seconds per request), and asked the log what was slow. It found only two kinds of queries:

| Query plan | Times it was slower than 50 ms | Average | Slowest |
|---|---|---|---|
| `IXSCAN { status: 1 }` (list + counts) | 450 | 191 ms | 1,166 ms |
| `IXSCAN { slug }, IXSCAN { name }` (search) | 59 | 976 ms | 1,657 ms |

That's exactly what the table above predicted. In a real app you wouldn't know the queries in advance, so this log is how you'd **find** them. (We set the profiler back to off afterwards. It slows every query down a little.)

### Step 3: the ESR indexes

**What we added** (in `src/products/schemas/product.schema.ts`):

```ts
ProductSchema.index({ status: 1, category: 1, createdAt: -1, _id: -1 });
ProductSchema.index({ status: 1, createdAt: -1, _id: -1 });
```

**Tests:** the two red tests from Step 2 turned green with no other change. Full suites: 189 e2e and 40 unit tests pass.

**The plan, before and after** (one request, from `npm run bench:explain`; raw data in `bench/results/explain-step3.json`):

| Request | Plan before | Plan after | Docs read before | Docs read after |
|---|---|---|---|---|
| First page | `IXSCAN {status}` + **SORT** | `IXSCAN {status, createdAt, _id}`, no sort | 79,742 | **20** |
| One category | `IXSCAN {category, brand, status}` + **SORT** | `IXSCAN {status, category, createdAt, _id}`, no sort | 3,377 | **20** |
| Far page (`page=2000`) | `IXSCAN {status}` + **SORT** | `IXSCAN {status, createdAt, _id}`, no sort | 79,742 | 20 docs, but **40,000 index keys** |

**The load test, before and after** (20 connections, 30 s; raw data in `bench/results/step3-indexes.json`):

| Request | p95 before | p95 after | Requests/second before → after |
|---|---|---|---|
| First page, newest first | 731 ms | **85 ms** (8.6x faster) | 31 → 334 |
| One category | 62 ms | **39 ms** | 429 → 624 |
| Price 100-500, in stock | over 10 s | over 10 s (unchanged, Step 5) | 0 → 0 |
| Search "mug" | 7,839 ms | 3,265 ms (Step 6) | 2.4 → 7.4 |
| Far page (`page=2000`) | 972 ms | **352 ms** | 24 → 65 |
| One product page | 11 ms | 10 ms (not touched) | |
| Category tree | 10 ms | 11 ms (not touched) | |

**What we learned:**

1. **Two lines of schema made the main page 8.6 times faster** and able to serve 10 times more requests per second. No code change. That's the power of an index in the right order.
2. **Now we can see the cost of `skip`.** In Step 1, the far page was slow because of the sort, which hid `skip`. With the sort gone, the plan for `page=2000` reads only 20 documents, but walks **40,000 index entries** to get there. That's `skip` walking over everything before page 2,000. The far page (352 ms) is now 4 times slower than page 1 (85 ms), and it gets worse the further you go. Step 4 (cursors) fixes this.
3. **What is left on the first page is the count.** The plan shows the 20 products take 0 ms in the database, but the "how many products in total?" question still reads 79,742 index entries (12 ms) on every request. Step 4 removes it for the storefront.
4. **Search got faster without us touching it.** Search sorts newest first too, so MongoDB can now walk the new index in date order and stop once it has 20 matches, instead of scanning the `name` and `slug` indexes. But its count still reads every product, so it's still very slow. Step 6.

**3.4: the old indexes, checked against the code** (we searched every query in `src/`, then used `explain` in `mongosh`):

| Old index | Who uses it? | Verdict |
|---|---|---|
| products `{status}` (from `index: true`) | Nothing that the new `{status, createdAt, _id}` can't do: it starts with `status` | Redundant. Step 9 candidate |
| products `{category}` (from `index: true`) | The admin list filtered by category without a status (`GET /products?category=...`) | Its job can also be done by `{category, brand, status}`, which starts with `category`. Step 9 candidate |
| products `{category, brand, status}` | The storefront no longer picks it (the new index wins). Maybe the admin category filter | Step 9 decides, with `$indexStats` |
| products `{brand}` (from `index: true`) | Nobody. The brand filter is an "ignore case" `$regex` (`^acme$` with `i`), which can't use it | Unused. Step 9 candidate |
| products `{name}` | Only the "ignore case" search `$regex`, which walks all its keys | Step 6 replaces it |
| products `{slug}` (unique) | The product page. Also keeps slugs unique | **Keep** (unique = correctness) |
| product_variants `{product, price, stock, isActive}` | Every variant query asks by `product` only (`find({product})`, `$in`, `$lookup`). None asks by price or stock **together with** product | Redundant: there's also a separate `{product}` index, and both start with `product`. Step 9 candidate |

**Two problems we found that the guide didn't plan for:**

- **The admin product list sorted all 100,000 products (fixed).** Without a `status` filter (the admin sees all statuses), `find({}).sort({ createdAt: -1 })` can't use our new indexes (they start with `status`), so the plan was `COLLSCAN` + `SORT`: 100,000 documents read, 64 ms. The guide says admin lists "are small", but the products list isn't. We wrote a test first (red: `COLLSCAN`), then added `{ createdAt: -1, _id: -1 }`. There's no "equals" field here, so by ESR the sort field comes first. After: `IXSCAN`, **10 documents read, 1 ms**. (Filtering the admin list by category alone still sorts that category's products in memory, about 4,000 of them. Small enough to leave for now.)
- **The brand filter can't use an index.** `brand` is matched with "ignore case" `$regex`. For a brand that doesn't exist, MongoDB walks all 79,742 published products to find nothing (201 ms). The same fix as search (Step 6) would work: save a lowercase copy of the brand and match it exactly.

### Step 4: cursor pagination

**What we built:**
- `src/common/pagination/cursor.ts`: makes the bookmark and reads it back. The bookmark is the last product's `createdAt` and `_id`, packed as base64url JSON with a version number `v`, so we can change what's inside later. Anything we didn't make ourselves → `400 INVALID_CURSOR`.
- `GET /store/products`: with no `page`, the answer is `{ data, nextCursor, hasMore }`. `after=<cursor>` continues from the bookmark. `?page=N` still gives the old answer, for old app versions. Sending `page` and `after` together → `400 INVALID_PAGINATION`.
- "Is there more?" without counting: we ask MongoDB for **21** products when the page has 20. If the 21st exists, `hasMore` is `true`. That's why the plan tests now expect 21 returned.
- Every list now sorts by `createdAt`, **then `_id`**. Without the tie-breaker, two products with the same date could swap places between two requests, and a product could be skipped or shown twice.

**How "after the bookmark" is written,** and why it looks a bit odd:

```ts
{ createdAt: { $lte: c }, $and: [{ $or: [{ createdAt: { $lt: c } }, { _id: { $lt: id } }] }] }
```

The plain version is "`createdAt < c`, OR (`createdAt = c` AND `_id < id`)". Written like that, as a top-level `$or`, MongoDB plans two separate index scans and merges them. The `$lte` range lets it **jump** inside the index to the bookmark. The `$or` then only drops the few products that share the bookmark's exact date.

**Tests:** 8 new e2e tests (`test/storefront-cursor.e2e-spec.ts`) and 10 unit tests (`cursor.spec.ts`), all red first. Two of the e2e tests check things from the guide: walking every page shows each product **exactly once**, even when 5 products share the same date; and adding a product mid-walk causes no duplicate. Two new plan tests: the storefront list asks **no count question**, and a far cursor page reads at most 42 index entries. Full suites: 200 e2e and 50 unit tests pass.

**The plan, same spot in the list** (after 39,980 products; `bench/results/explain-step4.json`):

| | Index keys read | Docs read | Database questions | Whole request |
|---|---|---|---|---|
| `?page=2000` (skip) | **40,000** | 20 | 4 (with the count) | 93 ms |
| `?after=<cursor>` | **22** | 22 | 3 (no count) | 9 ms |

**The load test** (20 connections, 30 s; `bench/results/step4-cursors.json`):

| Request | p95 before Step 0 | after Step 3 | after Step 4 |
|---|---|---|---|
| First page, newest first | 731 ms | 85 ms | **37 ms** |
| One category | 62 ms | 39 ms | **36 ms** |
| Far page, `?page=2000` (old apps) | 972 ms | 352 ms | 351 ms (unchanged: still `skip` + count) |
| Far page, cursor (same spot) | | | **40 ms** |
| Search "mug" | 7,839 ms | 3,265 ms | **118 ms** |
| Price 100-500, in stock | over 10 s | over 10 s | over 10 s (Step 5) |

**What we learned:**

1. **Page 2,000 with a cursor costs the same as page 1** (40 ms vs 37 ms). With `skip` it costs 351 ms, and it grows with every page.
2. **The count was half the cost of the first page.** Removing it took the first page from 85 ms to 37 ms, and requests per second from 334 to 649.
3. **Big surprise: search became 28 times faster (3,265 → 118 ms), and we didn't touch search.** The **count** was the slow part of search. Counting every product that contains "mug" forces MongoDB to check all 79,742 published products. Without the count, MongoDB walks the date index from the newest product and stops at the 21st mug. Mugs are about 4% of products, so that's around 500 products read. **But that's luck:** a search for a rare word, or a word that matches nothing, still walks everything. Step 6 is still needed.
4. **Old apps still pay the old price.** `?page=` keeps the count and `skip`, on purpose, so they don't break. They get faster only when people update the app.
5. **A tool for the bench, not for apps.** To measure "the same spot as page 2000" without walking 2,000 pages, the bench builds a cursor itself. Apps must never do that: the format is ours to change, which is why it has a version number.

### Step 5: the variant summary on the product

**A business decision first.** Today's price filter matched a product if **any** active variant's price **before discount** was in the range. With only `minPrice` and `maxPrice` on the product, we can't copy that rule exactly. A product with variants at 50 and 600 EGP "overlaps" 100–500, but has no variant in it. We chose to match on the **"from" price**: the cheapest active variant **after discount**, the price the shopper sees on the product card. It's one number, simple, and fast with an index. Two things change on purpose: discounts now count, and "in stock" no longer has to be the same variant as the price.

**What we built:**
- 4 new fields on products: `minPrice`, `maxPrice`, `inStock`, `hasDiscount` (`src/products/schemas/product.schema.ts`).
- **One function** computes them: `computeProductSummary` (`src/products/product-summary.ts`). It's pure (no database), so it's easy to unit-test.
- **One service** saves them: `ProductSummaryService.refresh(productId, session)`, called **inside the same transaction** as each change.
- **The write paths we found** (we searched the code for every `$inc` on stock and every variant/product write): product create, product update (discount), archive, add / edit / delete variant, inventory adjust, checkout, cancel (this also covers the payment-deadline job), and the late-payment re-reservation, including its "put back" path when stock is gone. That's 10 places. Two of them (product update and variant delete) **weren't in a transaction before**. Now they are, so the change and its summary can't disagree.
- **The cheap checkout trick:** stock changes only call `refresh` when a variant crosses 0 (`afterStockChange(product, before, after)`). Selling 1 of 50 doesn't touch the product.
- **The filters** now read the product fields. The whole `$lookup` code path is gone, about 150 lines.
- **The nightly check** (`check-product-summaries`, 03:30 Cairo time, on the Phase 5 maintenance queue) recomputes every summary in batches of 1,000, **logs** each wrong one and fixes it.
- **Migration:** `npm run migrate:product-summary`. It uses the same `checkAll` code as the nightly check.

**Tests:** 6 unit tests for the function and 12 e2e tests, one per write path, plus the nightly check (we break a summary on purpose) and the filters. All red first, except "inStock hides sold-out products", which also passed with the old code. A new plan test checks that the price + stock filter is **one `find` on products, with no `$lookup`**. (We wrote that plan test after the code, but it would fail on the old code: Step 1 showed the old filter was an `aggregate`.) Full suites: 213 e2e and 56 unit tests pass.

**Migration on the dev database:** 100,000 products checked, 98,892 filled, in **8.2 s**. The other 1,108 have no active variant, so their correct summary is the same as the defaults (no price, not in stock). Run again: **0** changes. That proves it's safe to run more than once. We also seeded 300 products into a scratch database with the new seed, and the migration found 0 to fix: the seed and the app compute the summary the same way.

**The plan for the price filter** (`bench/results/explain-step5.json`):

| | Before | After |
|---|---|---|
| Database questions | 1 `aggregate` with `$lookup` | 1 `find` |
| Plan | `IXSCAN {status}` + join + `SORT` | `IXSCAN {status, createdAt, _id}`, no sort |
| Documents read for 21 | 264,428 (products + variants) | **325** |
| Whole request | 1,065 ms | **50 ms** |

**The load test** (`bench/results/step5-summary.json`):

| Request | p95 Step 0 | Step 3 | Step 4 | **Step 5** |
|---|---|---|---|---|
| Price 100–500, in stock | all timed out (over 10 s) | timed out | timed out | **45 ms** (567 requests/s) |
| First page | 731 ms | 85 ms | 37 ms | 42 ms |
| One category | 62 ms | 39 ms | 36 ms | 39 ms |
| Search "mug" | 7,839 ms | 3,265 ms | 118 ms | 74 ms |
| Far page, cursor | | | 40 ms | 43 ms |
| Far page, `?page=2000` | 972 ms | 352 ms | 351 ms | 351 ms (p99 3.6 s, see below) |

**What we learned:**

1. **The price filter went from "never answers" to 45 ms.** It was the worst request in the shop, and now it's as fast as the plain first page.
2. **The trade-off is real.** Ten write paths now do a little more work. Two of them needed a transaction they didn't have before. And there's a new job to run every night. Reading got much faster; writing got a bit slower and more complex. Step 9 measures the write cost.
3. **Rare filters still walk a lot.** The plan walks the date index and checks each product's `minPrice`. For 100–500 EGP, about 8% of products match, so it reads 325 to find 21. For a **rare** range (100–105 EGP), it reads **23,834** products for 21 (99 ms alone). We tried a temporary index with the range field **after** the sort field, as ESR says (`{status, createdAt, _id, minPrice}`). Documents read dropped from 23,834 to **23**, because MongoDB checks `minPrice` inside the index before loading anything. But it still walks 23,834 index entries, and with the data already in memory the time only went from 31 to 21 ms. We removed the temporary index and kept it as an option for Step 9: it could **replace** `{status, createdAt, _id}` (same first fields, so it serves the same queries) at almost no extra cost.
4. **Numbers jump around.** The `?page=2000` row had one p99 spike of 3.6 s in this run, with no code change on that path. Something else on the laptop (disk, another app, garbage collection) slowed a few requests. That's why we look at p95 across runs, and why Step 10 says "run more than once".

### Step 6: search that uses an index (and Arabic)

**What we built:**
- `normalizeSearchText` (`src/common/text/search-text.ts`): lowercase; remove Arabic vowel marks and the tatweel (ـ); أ إ آ ٱ → ا; ى → ي; ة → ه; anything that isn't a letter or digit → a space.
- `searchText` on each product: the name in that clean form. It's set on create and on rename, in the same place as the name, so it can't go stale.
- **Search results** (`?search=`): a **text index** on `searchText` with `default_language: 'none'` (no English word stemming, which would damage Arabic words). Each word is sent in quotes, so a product must contain **all** the words. Without quotes, `$text` means **any** of them.
- **Suggestions** (`GET /store/products/suggest?q=`): an anchored prefix `^...`, case-sensitive (`searchText` is already lowercase), on a `{ status, searchText }` index. At most 10 results, A to Z, only the fields a suggestion list shows.
- **Migration:** `npm run migrate:product-search-text` (100,000 products in 5.6 s; safe to run again). The seed uses the same function.

**A bug we found on the way:** creating a product with an **Arabic** name and no slug gave a **500**. The slug maker only kept `a-z`, so "أكواب سيراميك" became an empty slug. Slugs now keep letters of any language ("أكواب-سيراميك"). It has its own commit and test.

**Tests:** 8 unit tests (the cleaning rules) and 17 e2e tests (whole words, all words, case, alef forms, ة/ه, vowel marks on either side, renamed products, regex characters, drafts hidden, suggestions, the Arabic slug), all red first. Two plan tests: search uses the text index (`_fts`), and suggestions use `{ status, searchText }` with no sort in memory. Full suites: 232 e2e and 64 unit tests pass.

**One thing we didn't expect in the plan:** for "mug" in the test database, MongoDB read 48 documents for 24 matches. The text plan loads every match **twice**: once to check the words (`TEXT_MATCH`), and once more for the `status` filter. The second read comes from memory, so it's cheap. It's still "about the number of matches", not "the whole collection".

**The plans** (one request; `bench/results/explain-step6.json`. The "before" numbers are the old query run by hand in `mongosh`):

| Search | Before (`$regex`, "ignore case") | After (text index) |
|---|---|---|
| A word nobody has ("xylophone") | **79,742** docs read, 225 ms | **0** docs read, under 1 ms |
| A common word ("mug", about 4% of products) | 481 docs read, 3 ms | 3,874 keys, 7,748 docs read, sorted in memory, 16 ms |
| Suggest "ergo" | (didn't exist) | 10 keys, 10 docs, no sort |

**The load test** (`bench/results/step6-search.json`):

| Request | p95 before Step 6 | p95 after Step 6 |
|---|---|---|
| Search "mug" | 74 ms | **148 ms** (slower!) |
| Search a word nobody has | (not measured under load; 225 ms alone) | **5 ms** (6,670 requests/s) |
| Suggest "ergo" | (new) | **6 ms** (5,651 requests/s) |
| Everything else | | unchanged (first page 44 ms, price 45 ms, cursor 43 ms) |

**What we learned: an index changes the *shape* of the cost, not just its size.**

1. **The old search was fast for common words by luck, and terrible for rare ones.** After Step 4, it walked the date index and stopped at the 21st match. With "mug" (4% of products), that's about 500 products. With a word nobody has, it never finds 21, so it walks **all 79,742** published products. That's the request a shopper with a typo makes.
2. **The text index is the opposite.** It jumps straight to the matching products: 0 work when nothing matches. But it can't give them in date order, so it must collect **every** match and sort them all. For a common word, that's more work than the old lucky walk: 148 ms instead of 74 ms at p95.
3. **Why we still keep it:** the cost now grows with **the number of matches**, which is predictable, and no longer with **the size of the shop**. The worst case went from "read all 80,000 products" to "read the products that contain the word". If a word matched half the shop, it would still be slow, and **that's** the point where a real search engine (Meilisearch, Elasticsearch, Atlas Search) earns its place. A search engine also ranks results by relevance and accepts spelling mistakes.
4. **Suggestions are the cheapest request in the shop** (6 ms at p95): 10 index entries, already in order.
5. **What we gave up:** partial words in search (`mu` doesn't find `mug`; that's what suggest is for), English plurals (`mugs` doesn't find `mug`, because there's no stemming), and the admin's old "part of the slug" search. The admin search now works like the storefront search.

### Step 7: counting the database questions (N+1)

**What we built:** `countQueries()` in `test/utils/query-plans.ts`. It reuses the profiler from Step 2, now counting **writes** too (inserts, updates, `findAndModify`), split by collection. The guide suggested Mongoose's debug output. We already had the profiler, and it sees what really reaches the database, including writes that Mongoose sends inside transactions.

**The test** (`test/query-count.e2e-spec.ts`): ask once with a short list and once with a long one, and expect the **same** count.

| Request | Short vs long | Questions (both) |
|---|---|---|
| Product list | 5 vs 30 products | 3 reads: products, categories (`$in`), variants (`$in`) |
| Product page | 2 vs 20 variants | 3 reads: product, category, variants |
| Cart | 1 vs 10 items | 3 reads: cart, variants (`$in`), products (`$in`) |
| My orders | 1 vs 5 orders | 2 reads: the page + the count |
| Admin orders | page of 2 vs 10 | 2 reads: the page + the count |
| Checkout | 1 vs 5 lines | **7 reads** for both. Writes: **6 vs 10** |

**Checkout's writes grow on purpose.** Each line is one atomic "check the stock and take it" update (`findOneAndUpdate` with `stock >= quantity`, from Phase 1). That's what stops two people from buying the last item. Putting all lines in one update would lose that per-line check. Everything else in checkout is one write no matter how many lines: the order, the stock movements (one `insertMany`), the outbox row, the counter, emptying the cart. So the test checks that writes grow by **exactly one per line**, and that the extra writes are on `product_variants`.

**The surprise: every test passed on the first run.** Our code already loads lists with `$in`, so there was no N+1 to fix. But a test that has never been red might be a test that can't fail. So we **broke the code on purpose** for a moment: `attachVariants` loaded variants with one query **per product**. The product-list test went red: **7** questions for 5 products, **32** for 30. Then we undid the change. Now we know the test catches N+1, and that the code doesn't have it. **Lesson: when a new test passes right away, make it fail once on purpose before you trust it.**

**Not done: `.lean()` and projections.** The guide lists them as free improvements. The product list still builds full Mongoose documents and sends every field, including the long `description`. With the list now at about 42 ms p95, and both changes touching the response the app reads (the `id` field and which fields are present), we left them out of this phase. They are a good small follow-up, measured with the bench like everything else.

### Step 8: a Redis cache for the tree and product pages

**What we built** (`src/cache/`): `CacheService.getOrBuild(key, ttl, load)`. It works like a note on your desk: the first request looks the answer up in MongoDB and writes the note in Redis; the next requests just read the note.

- **What we cache:** only answers that are **the same for everyone**: the category tree (`categories:tree`) and each product page (`product:<slug>`). Never a cart, an order or anything personal (a test checks that no cart key exists in Redis).
- **TTL:** 10 minutes, ±10% at random, so notes made together don't all expire in the same second.
- **After a change: save in MongoDB first, then delete the note** (we never rewrite it). The next reader builds a fresh one.
  - Product pages: `ProductSummaryService.refresh()` deletes the page. Every write that can change a product page already goes through it (Step 5): product edit, archive, variant add/edit/delete, and stock crossing zero (checkout, cancel, payment re-reserve, inventory adjust). One place, not ten. The page shows only "in stock: yes/no", never the count, so a stock change that stays above zero changes nothing on the page.
  - A **slug change** also deletes the note under the **old** slug, or the old address would keep working for 10 minutes.
  - Inside a **transaction**, the delete waits until the transaction has ended. If we deleted first, another request could rebuild the note from the **old** data before our commit, and it would stay wrong for 10 minutes.
  - Categories: any change deletes the tree **and every product page** (each page shows its category's name). Category changes are rare admin actions, so this is fine.
  - The nightly summary check (Step 5) deletes the pages it fixes.
- **One rebuild at a time** (the "stampede" problem): when the note is missing, the first request takes a short lock (`SET ... NX PX 5000`) and rebuilds. The others wait up to 1 s for the note. **Test:** 50 requests at once on an empty cache ask MongoDB **once**.
- **Redis down must not mean shop down.** The cache has its **own** Redis connection, set to fail fast (`enableOfflineQueue: false`, `commandTimeout: 200`). On any Redis error, we log at most one warning per 10 s and ask MongoDB. **Test:** the app is started with a Redis that doesn't exist, and the tree and a product page still answer 200. Errors from the loader itself (a 404) are **not** treated as Redis errors, and a 404 is never cached.

**Tests:** `test/cache.e2e-spec.ts`, 13 tests. Red first: the "zero questions the second time", "MongoDB asked once", TTL and "no cart key" tests failed; the "change shows at once" tests passed, because without a cache nothing can be stale. So we **broke the code on purpose** again: we removed the delete in `refresh()`. Three tests went red (price change, last unit sold, unpublished). Then we put it back. Full suites: 251 e2e and 64 unit tests pass.

**The numbers** (`bench/results/step8-cache.json`, 20 connections):

| Request | p95 before (Step 6) | p95 after | Requests/s before → after |
|---|---|---|---|
| One product page | 10.6 ms | **1.6 ms** | 2,573 → **17,116** |
| Category tree | 10.5 ms | **1.9 ms** | 2,576 → **12,599** |
| First page (not cached) | 43.7 ms | 38.7 ms | unchanged |

**What we learned:**
1. **The hard part of a cache is not reading, it's deleting.** Reading is 10 lines. Knowing **every** place that changes a cached answer is the real work. Step 5 gave us that for free: one `refresh()` that every product write already calls.
2. **"Delete after commit", not "delete, then commit".** The order matters, and it's invisible in normal tests. You only see it when two requests overlap.
3. **We did not cache the product list.** It has thousands of combinations (category × price × sort × cursor), each one changes on many writes, and with Steps 3–5 it's already about 40 ms. A cache there would add many delete rules for a small gain.
4. **A cache hides problems.** The first request after a change is still the slow, uncached one. That's why we fixed the queries first (Steps 3–7) and added the cache last.

### Step 9: removing the indexes nobody uses

**1. Which indexes are used?** `$indexStats` counts uses **since MongoDB started**. Ours had been running for 5 hours, through every earlier step, so the totals mixed old code with new. Example: `{category, brand, status}` showed 216,300 uses, all from before Step 3. So we took a **snapshot before and after one full load test**, and compared:

| Index | Uses during the full load test |
|---|---|
| products `{searchText: text}` | 112,145 |
| products `{status, searchText}` | 88,555 |
| variants `{product}` | 39,116 |
| products `{status, createdAt, _id}` | 26,626 |
| products `{status, category, createdAt, _id}` | 9,788 |
| products `{status}` | 1,305 (the "how many published?" count) |
| products `{category}`, `{brand}`, `{name}`, `{category, brand, status}` | **0** |
| variants `{product, price, stock, isActive}` | **0** |

**The load test only covers the storefront**, so a 0 is a clue, not proof. We checked the admin queries by hand with `explain`. One real need showed up: the **admin list filtered by category** used `{category}` and then read 393 products to find 20 in date order (261 ms). One new index, `{category, createdAt, _id}`, serves it with no sort, and replaces two old ones.

**We left alone:** unique indexes (`slug`, `sku`, emails, order numbers…), because they keep data **correct**, and the small collections (orders, carts, users…). They had no traffic in dev, so their 0 proves nothing.

**2. Hide first.** `hideIndex()` makes MongoDB ignore an index without deleting it; `unhideIndex()` brings it back in a second. With the 6 hidden:

| Query | Before | Hidden |
|---|---|---|
| Admin list by category | 393 docs, 261 ms | **21 docs, 1 ms** (the new index) |
| Count published products | `{status}`, COUNT_SCAN | `{status, category, ...}`, COUNT_SCAN. Same work |
| Variants of one product | `{product}`, 2 docs | same |

The first load test after hiding looked 5–6 ms slower on two rows. Hidden indexes can't slow queries that don't use them, so we ran a **fair A/B**: unhide → measure → hide → measure, twice, back to back. The result: no difference (±3 ms, in both directions). **Lesson: two runs 15 minutes apart on a laptop aren't a comparison. Measure A and B back to back, more than once.**

**3. Remove.** The schemas no longer declare them, and `npm run migrate:drop-unused-indexes` drops them by name. Mongoose **creates** missing indexes on start, but **never drops** old ones, so without the migration they would stay forever. It's safe to run twice (the second run says "already gone"). A new test pins the exact list of product and variant indexes, with the query each one serves. Adding an index is now a decision, not an accident.

**4. What it saves** (`bench/index-write-cost.mongosh.js`: the same 20,000 products and 40,000 variants inserted into scratch collections with each index set; median of 3 runs. Results in `bench/results/step9-indexes.json`):

| | Before (12 + 4 indexes) | After (8 + 3) |
|---|---|---|
| Insert 20,000 products | 1,126 ms | **825 ms** (−27%) |
| Insert 40,000 variants | 1,124 ms | **962 ms** (−14%) |
| Update 20,000 products (status + brand) | 1,466 ms | 1,278 ms (−13%, noisy) |
| Index size on dev, products + variants | 79 MB | **58 MB** |

Reading speed didn't change (the A/B above). Every save got cheaper, and the indexes take 21 MB less memory. Indexes work best when they all fit in RAM.

**Not done in this step:**
- **The brand filter** is still an "ignore case" `$regex`, which can't use an index. *(Fixed right after the phase: see "Follow-up: the brand filter" below.)*
- **`{status, createdAt, _id, minPrice}`** instead of `{status, createdAt, _id}` (Step 5's idea for rare price ranges). It would make every price change update one more index entry, and the price filter is already at about 46 ms p95. We left it out.

### Step 10: the final measurements and our speed goals

Same computer, same 100,000 products, same load test as Step 0: the **built** app, 20 connections, 30 s per request after a 5 s warm-up. `bench/results/before.json` → `bench/results/after.json`.

**The load test** (milliseconds; "–" = the request didn't exist in Step 0):

| Request | p50 before → after | p95 before → after | p99 before → after | Requests/s before → after |
|---|---|---|---|---|
| First page, newest first | 630 → **33** | 731 → **43** | 985 → **55** | 31 → **582** |
| One category | 46 → **33** | 62 → **42** | 70 → **51** | 429 → **585** |
| Price 100–500 EGP, in stock | **all 120 timed out** (1 s alone) → **37** | timed out → **48** | timed out → **57** | 0 → **529** |
| Search "mug" | 6,109 → **120** | 7,839 → **159** | 9,882 → **202** | 2.4 (14 errors) → **163** |
| Search a word nobody has | – → 3 | – → **5** | – → 6 | – → 6,404 |
| Suggest (search as you type) | – → 4 | – → **6** | – → 9 | – → 5,182 |
| Far page, `?page=2000` (old apps) | 790 → 304 | 972 → 393 | 2,292 → 460 | 24 → 65 |
| Far page with a cursor | – → 38 | – → **47** | – → 58 | – → 515 |
| One product page | 7 → **1.2** | 10.5 → **1.7** | 12.7 → **2.2** | 2,603 → **16,201** |
| Category tree | 7 → **1.6** | 10.2 → **2.0** | 12.2 → **2.5** | 2,639 → **12,225** |

**The plans** (one request each, cache emptied first; `bench/results/explain-before.json` → `explain-after.json`). "Read" means documents read:

| Request | Before | After |
|---|---|---|
| First page | `IXSCAN {status}` + **SORT in memory**: 79,742 read, plus a count of 79,742 | `IXSCAN {status, createdAt, _id}`, no sort: **21 read**, no count |
| One category | `{category, brand, status}` + SORT: 3,377 read, plus a count | `{status, category, createdAt, _id}`: **21 read**, no count |
| Price + stock | `$lookup` on every product's variants + SORT: **264,428 read** | `minPrice` on the product (Step 5): about 325 read |
| Search "mug" | `$regex` on `name` and `slug`: **200,000 keys** + a count of 79,742 | text index: 3,874 keys, sorted in memory (the matches only) |
| Search, no match | 79,742 read | **0** |
| Far page, cursor | (didn't exist) | **22 keys, 22 read** |
| Far page, `?page=2000` | 79,742 read + SORT | 40,000 keys (skip), 20 read, no sort |
| Product page | 1 read (already fine) | from Redis: **0 questions** (on a miss: 1 read) |
| Category tree | a full scan of 32 categories | from Redis: **0 questions** |

**Our speed goals** (p95 at 20 connections, on this laptop, with 100,000 products):

| Request | p95 goal | Today | Met? |
|---|---|---|---|
| Product list: first page, category, price, cursor pages | under **100 ms** | 42–48 ms | yes |
| Search results | under **250 ms** | 159 ms ("mug": 4% of products) | yes |
| Suggestions, and searches with few matches | under **20 ms** | 5–6 ms | yes |
| One product page | under **50 ms** | 1.7 ms (cache); about 10 ms on a miss | yes |
| Category tree | under **20 ms** | 2 ms | yes |
| `?page=N` far pages | no goal: kept only for old app versions | 393 ms at page 2,000 | – |
| Checkout | under **300 ms** | **not measured under load** | ? |

**Why these numbers?** The list goal is generous on purpose (100 ms with 42 ms today): a goal should warn about a real slowdown, not about noise. Search gets its own, higher goal. Its cost grows with the number of matches (Step 6), and a word that matches half the shop would break it. That's the signal to move search to a search engine.

**Checkout isn't measured.** A checkout load test needs thousands of shoppers, each with their own cart and stock, and it would fill the dev database with orders. We left it for Phase 11, which runs the load test automatically on its own database. Until then, the query-count test (Step 7) is the guard: checkout asks 7 reads, whatever the cart size.

**What we learned in the whole phase:**
1. **Measure first, then change one thing, then measure again.** Every step has a before and an after. Two of our guesses were wrong: the admin list had no problem until we looked (Step 3), and search with a common word got **slower** (Step 6).
2. **Most of the speed came from indexes that match the question** (ESR), and from not asking unnecessary questions (no count; cursors instead of skip). The cache came **last**, on purpose.
3. **Every speed-up has a price somewhere else:** copies that must be kept up to date (Step 5), cache notes that must be deleted (Step 8), indexes that slow every save (Step 9). We wrote each price down.
4. **A test that has never failed proves nothing.** Three times we broke the code on purpose to watch a new test go red.

### Follow-up: the brand filter

**The problem (found in Step 3, left open in Step 9):** the brand filter was an "ignore case" `$regex` (`^acme$` with `i`), and MongoDB can't use an index for that. It walked the products newest first and checked each one's brand, just like the old search (Step 6). For a big brand, it finds 20 quickly. For a brand nobody has, it reads **every** published product to find nothing. And the filter is open to shoppers (`/store/products?brand=`), not only the admin.

**The fix (the same idea as search):**
- `brandKeyOf()` in `src/common/text/search-text.ts`: the brand through `normalizeSearchText` (lowercase, Arabic variants and vowel marks unified), or `null` for no brand.
- `brandKey` on each product: set on create and when `brand` changes, never anywhere else. `npm run migrate:product-brand-key` filled it (100,000 products in 5 s; a second run updates 0). The seed sets it too.
- The filter matches `brandKey` **exactly**, with a new index `{status, brandKey, createdAt, _id}` (ESR: two equality fields, then the sort).
- **The admin list** has no status. Without one, the index (which starts with `status`) can't help. So when the admin filters by brand, we ask `status: { $in: [published, draft, archived] }`. MongoDB reads the three sorted runs and merges them (`SORT_MERGE`): no sort in memory, about 20 products read per status.
- **A small bug the tests found:** `?brand=.*` cleans down to nothing, and "no brand" meant "no filter", so it returned **every** product. Now a brand made only of punctuation finds nothing, like search.

**Tests:** 7 e2e tests (case, spaces, whole brand only, Arabic, regex characters, renaming the brand, drafts for shoppers vs the admin), 3 plan tests (a brand reads about 20, a brand nobody has reads **0**, the admin filter doesn't sort in memory), 2 unit tests, and the pinned index list. All red first. Full suites: 263 e2e and 66 unit tests pass.

**The numbers** (`bench/results/brand-before.json` → `brand-after.json`; plans in `explain-brand-before.json` → `explain-brand-after.json`):

| Brand filter | Docs read before → after | p95 before → after | Requests/s before → after |
|---|---|---|---|
| A big brand (11,630 products) | 144 → **21** | 47 → 54 ms (noise) | 546 → 501 |
| A small brand (1,078 products) | 1,601 → **21** | 56 → **44 ms** | 492 → 563 |
| A brand nobody has | **79,742** → **0** | **1,498 → 4.4 ms** | **15 → 6,967** |

The big brand was already fast: walking newest first, it finds 20 of its products after about 144. The difference there is noise (the plan reads less, not more). The real win is the worst case. Before, one shopper typing a brand that doesn't exist cost as much as about 300 normal requests.

**The cost:** one more index on products (8 → 9), so every save does a bit more work (Step 9). It's worth it here: it serves a filter shoppers use, and it removes the last "read the whole shop" request we know of.
