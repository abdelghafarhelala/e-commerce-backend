# Phase 9: Features that teach data-modeling trade-offs

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 8](./phase-8-security.md) merged.

This guide is written for someone **learning** backend. Every new word is explained the first time it appears, and there is a **word list** right below. If a sentence still doesn't make sense, that's a bug in this guide: ask, and we fix the guide.

The features in this phase are small: coupons, reviews, a wishlist. The **lessons** are big, and they come up on every real team: two people using the last coupon at the same moment, a copied number that slowly becomes wrong, a deleted user whose orders still exist, and renaming a field while the app keeps running.

---

## Words you will meet (read this first)

| Word | What it means, in plain words |
|---|---|
| **Data modeling** | Deciding **what** we store, **where**, and in **what shape**: one collection or two, a copy or a link, a field or a nested object. Every choice makes some things easy and others hard. |
| **Race condition** | Two requests read the same thing at the same time, both decide "OK", and both write. Phase 1 had it with stock; coupons have the same one with "uses left". |
| **Conditional update** | An update with a condition inside it: "add 1 to `usedCount`, **but only if** `usedCount < maxUses`". MongoDB checks and writes in one step, so two requests can't both pass. Phase 1 used it for stock (`stock: { $gte: qty }`). |
| **Unique compound index** | An index on **two** fields together that refuses duplicates of the pair: `{ user, product }` unique means one user can save a product once, but many users can save it, and one user can save many products. |
| **Denormalization** | Keeping a **copy** of data somewhere else to make reads fast. Example: storing `ratingAverage` on the product so the product page doesn't read 10,000 reviews. We did this in Phase 6 (`minPrice`, `inStock`). |
| **Stale copy** | A copy that no longer matches the original, because one write updated the original and forgot (or failed) to update the copy. Every copy can go stale; the question is how you **notice** and **repair** it. |
| **Soft delete** | "Deleting" by setting `deletedAt` instead of removing the document. The data stays (for orders, history, the law), but the app treats it as gone. |
| **Hard delete** | Really removing the document. Clean, but anything that pointed to it now points to nothing. |
| **Dangling reference** | An id that points to a document that doesn't exist anymore. Like a phone number for a line that was cut. |
| **Partial index** | An index that only covers documents matching a filter, for example "only users where `deletedAt` is null". Used to make `email` unique **among active users only**. |
| **Anonymize** | Replacing personal data (name, email, phone) with meaningless values, so the record stays (for orders and totals) but no longer says who the person was. |
| **Schema migration** | Changing the shape of data that's already in the database: adding a field, renaming one, moving it. Code changes in one deploy; data must change too. |
| **Expand → migrate → contract** | The safe way to rename or reshape a field with no downtime, in three deploys: **expand** (the code writes both shapes and reads either), **migrate** (a script converts old documents), **contract** (the code uses only the new shape; the old field is removed). |
| **Rolling deploy** | Replacing servers one at a time, so for a few minutes **old and new code run together** on the same database. This is why a rename in one step breaks things. |
| **Snapshot** | A copy taken at a moment and **never changed** afterwards. Orders keep a snapshot of the product name, price and address (Phase 3): if the product changes, the order must not. |

---

## Why this phase exists

Here is what the code and the dev database show **today** (checked before writing this guide):

| What | What happens today | Where |
|---|---|---|
| No coupons | Only product/variant discounts set by an admin | — |
| No reviews or ratings | — | — |
| No wishlist | — | — |
| **Deleted users leave orders pointing to nothing** | `DELETE /users/:id` really removes the user. In the dev database, **all 4 orders** point to a user that no longer exists | `users.service.ts` `remove()` |
| A category can be deleted while products use it | `remove()` checks for subcategories, but not for products. The products then point to a missing category | `categories.service.ts` `remove()` |
| Deletes work differently everywhere | Products: draft → hard delete, else `archived`. Users, categories, attributes, addresses: hard delete (addresses are fine: orders keep a snapshot) | each service |
| Migrations don't remember what ran | 6 scripts; you run them by hand, in order (CLAUDE.md table). Nothing records which ones a database already has | `src/database/migrations/` |
| Discounts are two flat fields | `discountType` + `discountValue` on products **and** variants, used in 36 places in 15 files | `product.schema.ts`, `product-variant.schema.ts` |

That last row isn't a bug. It's our **practice field** for Step 5: changing its shape safely teaches the rename skill without inventing a fake problem.

**The goal of this phase:** add 3 features that each teach one trade-off, make deleting consistent, and learn to change data shape with no downtime.

Same rule as every phase: **write the test first, watch it fail, then make it pass.**

---

## The steps

```
Step 0   A migration runner: the database remembers which migrations ran
Step 1   Coupons: the last use, taken by 500 people at once
Step 2   Reviews and ratings: only buyers, and a copied average that must stay right
Step 3   Wishlist: a unique pair, and a list that never does N+1 queries
Step 4   Deleting consistently: soft delete, anonymized users, "in use" refusals
Step 5   Expand → migrate → contract: reshaping the discount fields with no downtime
```

Each step is one commit, with its own tests. Step 5 is **three** commits (one per deploy), on purpose.

---

## Step 0: A migration runner

### The problem

Today each migration is a script you run by hand: `npm run migrate:product-summary`, then the next. To know which ones a database needs, you read the table in `CLAUDE.md` and **remember** what you ran on staging and production. On a team, someone always forgets one.

### The idea

A small collection, `migrations`, gets one document per migration that **finished**:

```
{ _id: '2026-12-16-product-brand-key', ranAt: 2026-12-21T10:00:00Z, ms: 4210 }
```

- `npm run migrate` runs, **in file-name order** (the date prefix), every migration that isn't in the collection, and records each one when it ends.
- `npm run migrate:status` lists what ran and what's pending, and changes nothing.
- A migration that fails is **not** recorded, so the next run tries it again. That's safe because every migration is already "run twice, change nothing" (a rule we kept since Phase 1).
- Two servers starting `npm run migrate` together: a **lock** document (`_id: 'lock'`, created with a unique `_id`, expires after 30 minutes) lets only one run. The other waits or stops with a clear message.

The 6 existing scripts become entries of the runner. Their `npm run migrate:<name>` scripts stay, for running one by hand.

**A fresh database** filled by `npm run seed` needs no migrations, so the seed marks all of them as already run.

### Tests first

- A fake migration list: `migrate` runs the 2 pending ones in order and records them; a second `migrate` runs nothing.
- A migration that throws is not recorded; the next one isn't started.
- `status` shows pending vs done and writes nothing.
- Two `migrate` calls at the same time: each migration runs **once** (count the runs).
- After `seed`, `status` shows nothing pending.

---

## Step 1: Coupons

### What a coupon is here

| Field | Example | Meaning |
|---|---|---|
| `code` | `RAMADAN25` | What the shopper types. Stored in upper case; unique |
| `type`, `value` | `percent`, `25` / `fixed`, `5000` | 25 % off, or 50.00 EGP off (money in minor units, as always) |
| `minSubtotal` | `20000` | Only for carts of 200 EGP or more |
| `maxDiscount` | `10000` | A percent coupon never takes off more than 100 EGP |
| `maxUses` | `100` | Total uses for everybody; `null` = no limit |
| `usedCount` | `37` | Uses so far |
| `startsAt`, `endsAt` | dates | When it works |
| `isActive` | `true` | An admin can switch it off at once |

### The race, again

`maxUses = 100`, `usedCount = 99`. 500 people press "Place order" in the same second. If the code **reads** `usedCount`, sees 99 < 100, and then **writes** 100, many requests read 99 before any writes: the coupon gets used 200 times.

The fix is the same as stock in Phase 1: one conditional update, inside the checkout transaction:

```ts
coupons.findOneAndUpdate(
  { _id, isActive: true, $or: [{ maxUses: null }, { usedCount: { $lt: maxUses } }] },
  { $inc: { usedCount: 1 } },
)
// null → someone took the last use: 409 COUPON_USED_UP, and the whole order rolls back
```

(The real filter compares `usedCount` with the document's own `maxUses` field using `$expr`. The idea is the same.)

### "Once per customer": a unique compound index

A `coupon_redemptions` collection gets one row per use: `{ coupon, user, order }`, with a **unique index on `{ coupon, user }`**. The row is inserted in the same transaction. A second use by the same user hits the unique index (`E11000`), and we answer `409 COUPON_ALREADY_USED`. Two parallel checkouts by the same user: the database refuses one, no matter the timing.

(If you choose "N times per customer" in decision 2, the unique index can't count to N. The redemption then stores a counter instead. That's why the decision matters.)

### Where the coupon fits in checkout

```
subtotal (after product discounts)  →  minus coupon discount  →  plus shipping  =  total
```

- The checkout body gets `couponCode` (optional). It goes into the **idempotency hash** (Phase 3): the same key with a different coupon is a different request (`422 IDEMPOTENCY_KEY_REUSED`).
- `expectedTotal` includes the coupon. The Flutter app first calls `POST /cart/coupon/preview { code }` to show the discount, then sends the code at checkout.
- The order keeps a **snapshot**: `coupon: { code, type, value, discount }`. Editing or deleting the coupon later never changes old orders.
- **Cancelling** the order (shopper, admin, or an unpaid card order that expires) gives the use back: `usedCount - 1` and the redemption row removed, in the cancel's transaction.
- A **refund** doesn't give it back (the order was delivered and used the coupon).

### Endpoints

- `POST /cart/coupon/preview` (guest or user): `{ code }` → `{ code, discount, totalAfter }` or `400 COUPON_INVALID` with a reason (`NOT_FOUND`, `NOT_STARTED`, `EXPIRED`, `INACTIVE`, `MIN_SUBTOTAL`, `USED_UP`).
- `/admin/coupons`: create, list (cursor, ≤ 100), read, update, deactivate. Audit-logged (Phase 8).
- No public "list all coupons": codes are a secret to share, not a catalog. Preview is rate limited (30 per minute per IP) so nobody can guess codes.

### Tests first

- **500 parallel checkouts** with `maxUses = 100`: exactly 100 orders get the coupon, `usedCount` is 100, the other 400 answer `409 COUPON_USED_UP`, and their stock is untouched.
- The same user, 2 parallel checkouts with a "once per customer" coupon: one wins, one `409 COUPON_ALREADY_USED`.
- Percent with `maxDiscount`, fixed bigger than the subtotal (total never below shipping), `minSubtotal`, dates, inactive.
- Cancel returns the use; an expired card order returns the use.
- Changing the coupon after an order doesn't change the order.
- Same idempotency key + a different coupon → `422`.

---

## Step 2: Reviews and ratings

### Who can review

Only someone who **bought** the product: they have an order with that product, in status `delivered` (decision 3). One review per user per product: unique index `{ product, user }`. Editing is allowed; a second `POST` answers `409 ALREADY_REVIEWED`.

A review: `{ product, user, rating (1–5), title?, body?, createdAt, updatedAt, hiddenAt }`. The shopper's name shown is a **snapshot** taken at review time (`authorName`), so it doesn't need a lookup per review.

### The copied average

The product page shows "4.3 ★ (128 reviews)". Reading 128 reviews to compute that on every page view is slow, so the product keeps a **copy**: `ratingCount` and `ratingSum` (and the average is `ratingSum / ratingCount`).

Why a **sum**, not the average? Updating an average needs the old average **and** the count, and rounding errors pile up over thousands of updates. A sum and a count change with a plain `$inc`, never round, and work in any order:

| Action | Update on the product (same transaction as the review) |
|---|---|
| New review, 5 ★ | `$inc: { ratingSum: 5, ratingCount: 1 }` |
| Edit 5 ★ → 2 ★ | `$inc: { ratingSum: -3 }` |
| Delete or hide a 2 ★ | `$inc: { ratingSum: -2, ratingCount: -1 }` |

### How the copy goes stale anyway

Even inside a transaction, copies drift in real life: someone edits the database by hand, an old bug wrote the wrong number, a script imports reviews directly. So we add a **repair**:

- A nightly job (`repair-ratings`, Phase 5 scheduler) recomputes `ratingSum`/`ratingCount` for every product from the reviews (one aggregation, in batches), **fixes** the wrong ones, and logs how many it fixed.
- Zero fixed is the normal result. A non-zero number means a bug somewhere: that's the alarm.

The test breaks the copy on purpose (`updateOne` the product to wrong numbers), runs the repair, and checks it's right again.

### Endpoints

- `GET /store/products/:slug/reviews` (public): newest first, cursor paging, ≤ 100; hidden reviews never shown. Also `?rating=5`.
- `POST /products/:productId/reviews`, `PATCH`/`DELETE /reviews/:id` (the author only; others get `404`, as in Phase 3).
- `GET /users/me/reviews`.
- `POST /admin/reviews/:id/hide` and `/unhide`: audit-logged. Hiding removes it from the average.
- Storefront product lists and detail show `ratingAverage` (1 decimal) and `ratingCount`. A sort by rating (`?sort=rating`) needs an index; decision 3 says whether we add it.

### Tests first

- Not bought / bought but not delivered → `403 NOT_A_BUYER`. Delivered → `201`.
- A second review → `409`. Edit changes the average correctly; delete and hide too.
- 20 parallel reviews by 20 buyers on one product: `ratingCount` is exactly 20 and the sum matches.
- Repair fixes a broken copy, and reports 0 when nothing is wrong.
- Someone else's review: `PATCH`/`DELETE` → `404`.

---

## Step 3: Wishlist

### Shape

`wishlist_items`: `{ user, product, createdAt }` with a **unique index on `{ user, product }`** (decision 4: per product, not per variant: the shopper picks size and color later).

- `PUT /users/me/wishlist/:productId` adds it. Adding twice is **not** an error: it answers the same `200` (a "set" operation is naturally idempotent, so a double tap in the app is harmless). The duplicate-key error is caught and turned into "already there".
- `DELETE /users/me/wishlist/:productId`: removing something that isn't there is also `200`.
- `GET /users/me/wishlist`: newest first, cursor paging, ≤ 100. Each item has the product's **current** name, image, price, `inStock`, and `available: false` if the product was archived or deleted (it stays in the list, greyed out, instead of disappearing without explanation).
- At most **200 items** per user (`409 WISHLIST_FULL`). Without a cap, a script can add 100,000 products and every list request gets slow.

### The N+1 trap

The lazy way: read the 20 wishlist rows, then read each product one by one: 1 + 20 = 21 database questions. With 100 items, 101. That's **N+1**. The right way: read the rows, then **one** `find({ _id: { $in: ids } })` for all products: always 2 questions. The Phase 6 query-count test helper checks it: 1 item and 50 items must ask the same number of questions.

### Tests first

- Add twice → one row; remove twice → fine.
- The same product for 2 users → 2 rows. The unique index exists (read it from the collection).
- Archived product → `available: false`, still listed. Unknown product id → `404`.
- 201st item → `409`.
- Query count: same for 1 and 50 items.

---

## Step 4: Deleting consistently

### The rule we'll follow

| Thing | How it's "deleted" | Why |
|---|---|---|
| **User** | Soft delete + anonymize (decision 5) | Orders, reviews and the audit log point to users and must keep making sense. Personal data must go |
| **Product** | Stays as today: a draft with no history is really deleted; anything else is `archived` | Orders keep a snapshot; archived products still explain old carts and wishlists |
| **Category** | Refused while products or subcategories use it: `409 CATEGORY_IN_USE` (decision 6) | Today it leaves products pointing at nothing |
| **Attribute** | Really deleted (as today) | Nothing points to it: a variant's `options` are plain text (`{ Color: 'Red' }`), not links. Deleting "Color" only removes it from the admin's pick list |
| **Coupon** | Never deleted; deactivated (`isActive: false`) | Orders keep its snapshot; the redemptions keep the counts honest |
| **Review** | The author deletes: really deleted. An admin hides: `hiddenAt` | The author owns it; hiding is reversible |
| **Address** | Really deleted (as today) | Orders keep a snapshot |

### Users, in detail

`DELETE /users/:id` (admin) and a new `DELETE /users/me` ("delete my account", needs the password again) do, in one transaction:

1. `deletedAt = now`, `email = deleted-<id>@deleted.invalid`, `name = 'Deleted user'`, `phone = null`, password removed (`.invalid` is a domain reserved by the internet standards: it can never receive mail).
2. Sessions removed, the Phase 8 "valid after" date set: every token stops working.
3. Addresses, cart and wishlist removed. Orders, reviews (their `authorName` becomes "Deleted user") and audit rows stay.

Can the person sign up again with the same email? Yes: the email was replaced, so the unique index no longer sees it. That's the main reason to **anonymize** and not just set `deletedAt`.

(The other classic way is a **partial unique index**: `{ email: 1 }` unique, with `partialFilterExpression: { deletedAt: null }`. It keeps the real email on the deleted row and still lets someone sign up with it. We don't need it for users, because we anonymize. But it's a common tool on real teams, so one small test shows how it behaves.)

Every query for users must now skip deleted ones: login, forgot-password, admin lists. One place does it: a `notDeleted` filter used by `UsersService`, plus a test that a deleted user can't log in, reset, or appear in `GET /users`.

### Fixing the old data

A migration (run by the Step 0 runner, of course):
- Orders whose user no longer exists (4 of 4 in the dev database): there's nothing to anonymize (the user is gone), and the order already has its snapshot. The migration counts them and logs them; the admin order view shows "Deleted user" when the user is missing or deleted.
- Products whose category no longer exists: counted and listed (0 in the dev database today). We fix them by hand, not automatically: putting a product in the wrong category silently is worse.

### Tests first

- Delete a user who has orders: the orders still load, show "Deleted user", totals unchanged. The old email can register again.
- A deleted user's token, refresh, login, forgot-password: all fail.
- `DELETE /users/me` with a wrong password → `401`.
- Category with products → `409 CATEGORY_IN_USE`; an empty category is deleted.
- A partial unique index, learned in a small test: two deleted rows with the same value are allowed, two active ones aren't.

---

## Step 5: Expand → migrate → contract

### Why a one-step rename breaks

We want this shape on products and variants:

```
before:  { discountType: 'percent', discountValue: 10 }
after:   { discount: { type: 'percent', value: 10 } }
```

Imagine doing it in one deploy: new code + a migration that moves the data. During the **rolling deploy**, for a few minutes:
- **Old** servers still run, and read `discountType`. The migration already moved it, so they see **no discount**: customers are charged full price. Or the other way round: the migration hasn't reached a product yet, and the **new** servers see no `discount` there.
- An admin saves a product on an **old** server during the migration: it writes the old fields **after** the script passed, and that discount is lost.

Nothing crashes. Prices are just quietly wrong, which is worse.

### Three deploys

| Deploy | Code writes | Code reads | Data |
|---|---|---|---|
| **1. Expand** | **both** shapes | new if present, else old | unchanged |
| **2. Migrate** | both | new if present, else old | a script fills `discount` on every old document (batches of 1,000, run twice = no change) |
| **3. Contract** | only new | only new | a migration `$unset`s the old fields |

Between each deploy, every server runs the same version, so old and new code never disagree about where the discount lives. The order of the three is the whole trick: each deploy only needs the one before it to be **finished**.

- One helper, `discountOf(doc)`, is the only place that reads a discount (new shape first, then old). Today 36 places read the fields directly: that's what Step 5.1 cleans up first.
- **Orders are not migrated.** Their `discountType`/`discountValue` are part of a **snapshot**: history is never rewritten. The order schema keeps its shape.
- Indexes and the Phase 6 copies (`hasDiscount`, `minPrice`) must keep working in all three deploys: the tests check them after each one.

### Tests first

- 5.1 (expand): a product saved by the app has **both** shapes; a product with **only** the old shape (inserted directly, as old data) is still priced right in the store, the cart and checkout.
- 5.2 (migrate): the migration converts old documents, leaves new ones alone, and a second run changes nothing.
- 5.3 (contract): no document has the old fields; the code no longer mentions them (a grep test, like Phase 8's secret scan); every price test still passes.

---

## Decisions for you (before we start)

1. **Migration tool:** our **own small runner** (recommended: ~100 lines, keeps the 6 scripts as they are, no new package, and you see exactly how it works), or the `migrate-mongo` package the roadmap mentions (used by many teams; its own file format and config, so the 6 scripts must be rewritten).
2. **Coupon rules:**
   - one coupon per order (recommended) or several;
   - "once per customer" as an **option on each coupon** (recommended: `perUserLimit: 1` or `null`), or a number N per customer;
   - free shipping is decided on the subtotal **after** the coupon (recommended: the amount actually paid) or before.
3. **Reviews:** only after the order is **delivered** (recommended) or already when paid? Shown **at once**, with admins able to hide (recommended), or only after an admin approves? Add a "sort by rating" to the store (an extra index) now, or later (recommended: later, when there are reviews to sort)?
4. **Wishlist:** one item per **product** (recommended) or per **variant** (size/color)?
5. **Deleted users:** soft delete + **anonymize** (recommended: the email can sign up again, personal data is gone) or soft delete only (keeps the real data; needs a partial index; personal data stays forever)? Add **"delete my account"** for shoppers (recommended: app stores ask for it) or admin-only?
6. **Category in use:** refuse with `409` (recommended) or move the products to the parent category automatically?
7. **Practice rename:** the discount fields (recommended: real, touches pricing, so tests matter) or something smaller (like `User.phone` → `phoneNumber`)?

**Your answers:** you asked to build the whole phase, so we went with every recommended answer:

1. Our own small runner (no new package).
2. One coupon per order; "once per customer" as an option on each coupon (`perUserLimit: 1` or `null`); free shipping decided on the subtotal **after** the coupon.
3. Reviews only after the order is **delivered**; shown at once, admins can hide; no "sort by rating" yet.
4. Wishlist per **product**.
5. Deleted users: soft delete + **anonymize**; shoppers get **"delete my account"**.
6. A category in use: refuse with `409`.
7. Practice rename: the **discount fields**.

Any of these can still change: tell us, and we adjust the step.

---

## When something goes wrong

| What you see | Why it happens | What to do |
|---|---|---|
| `migrate` says "another run holds the lock" | Another server is migrating, or a run crashed | Wait; a crashed run's lock expires after 30 minutes. `migrate:status` shows who holds it |
| A coupon was used more than `maxUses` | The check was a read and a separate write | Use the conditional `findOneAndUpdate`; the 500-parallel test catches it |
| `E11000 duplicate key` from checkout | Same user, same "once" coupon, twice | Expected: answer `409 COUPON_ALREADY_USED`, roll back |
| A product's rating doesn't match its reviews | The copy went stale | Run `repair-ratings`; then find the write that forgot the `$inc` |
| Deleted users still in the admin list | A query without the `notDeleted` filter | Use the `UsersService` helpers only |
| Discount gone during a deploy | Contract was deployed before migrate finished | Roll back to the expand version; it reads both shapes |
| The test DB has old-shape data after Step 5 | A fixture still writes `discountType` | Update the fixture; contract means nobody writes the old shape |

---

## Done checklist

- [x] Migration runner: `migrate`, `migrate:status`, a lock, the 6 old migrations registered, `seed` marks all as run
- [x] Coupons: parallel checkouts never exceed `maxUses` (tested with 200, not 500: see below); once-per-customer by unique index; snapshot on the order; cancel returns the use
- [x] Reviews: buyers only; one per product; `ratingSum`/`ratingCount` by `$inc` in the same transaction; nightly repair proven by breaking the copy
- [x] Wishlist: unique `{ user, product }`; add/remove idempotent; cap of 200; no N+1 (query-count test)
- [x] Deleting: users soft-deleted and anonymized; a category with products refuses; old dangling references counted
- [x] Expand → migrate → contract on the discount fields, in 3 commits; order snapshots untouched
- [x] New migrations in the `CLAUDE.md` table
- [x] Reference doc `docs/14-data-modeling.md` (coupons, reviews, wishlist, deleting, migrations, error codes, Flutter contract)
- [ ] PR merged into `master`

---

## After this phase, you should be able to explain (in your own words)

- Why "read, check, write" breaks under load, and how one conditional update fixes it.
- What a unique compound index guarantees that application code can't.
- Why we store a sum and a count instead of an average, and how to notice a stale copy.
- What N+1 queries are and how `$in` avoids them.
- Soft delete vs hard delete vs anonymize, and when each is right.
- Why an order is a snapshot, and why we never migrate history.
- Why a rename needs three deploys, and what breaks with one.

---

## What actually happened

Real numbers come from the dev database (100,000 products, 224,714 variants) and the test suites.

### Step 0: the migration runner

- On the dev database, `migrate:status` listed all 6 old migrations as pending (the database had never recorded them). `migrate` ran them all: nothing needed changing (they had already been run by hand). A second `migrate` printed "Nothing to migrate".
- A test proved its worth later: it checks that migrations are listed **in file-name order**. In Step 5, `drop-old-discount-fields` and `fill-discount-object` had the same date, and "d" comes before "f": the drop would have run first. We dated the drop one day later.

### Step 1: coupons

- The race test runs **200** parallel checkouts on a coupon with `maxUses: 100` (not the 500 the guide planned: making 500 shoppers made the test slow, and 200 already overlaps heavily). Result: exactly 100 orders (`201`) and 100 × `409 COUPON_USED_UP`, in about 3 seconds. Stock went from 1,000 to 900: the refused orders took no stock.
- Surprise: a second use of a "once" coupon by the same shopper is usually caught **before** the transaction, by the normal check (`400 COUPON_INVALID`, reason `ALREADY_USED`). The unique index's `409 COUPON_ALREADY_USED` only shows up when two checkouts race. Both are tested.
- Old idempotency keys still work: `couponCode` is added to the request's fingerprint only when it is sent.
- A card payment that arrives after its order expired brings the order back, and takes the coupon use again. That can go one above `maxUses`. We accept it: the shopper paid.

### Step 2: reviews

- The copied rating is updated from the review **as it was** before the change (MongoDB returns it in the same atomic step), so two quick edits can't count twice.
- The product page cache is cleared after the transaction commits: the very next request sees the new average.
- The repair job is tested by breaking the copy on purpose (`ratingSum: 99, ratingCount: 7` on a product with one 4-star review): it fixed it. On correct data it fixes nothing.
- 20 buyers reviewing the same product at the same moment gave `ratingCount` exactly 20, with the right sum.

### Step 3: wishlist

- The query-count test measured **2 reads** for a wishlist of 50 items, the same as for 1 item: no N+1.

### Step 4: deleting

- The counting migration on the dev database found **4 orders whose user no longer exists** (deleted before Phase 9), **0** orders of soft-deleted users, and **0** products whose category is missing. The 4 orders now show "Deleted user" in the admin view; nothing else needed fixing.
- First try of the category check answered `500`: the two counts ran at the same time on one transaction session, which MongoDB does not allow. They now run one after the other.
- Forgot-password still answers `200` for a deleted user (it must look the same for every email, so nobody learns which emails have accounts). The worker simply makes no link.

### Step 5: expand → migrate → contract

- **The surprise of the phase.** In deploy 1 the new field first had `default: null`. Mongoose fills defaults when it **reads** a document, so every old product suddenly looked like "no discount" and was charged full price. The test that inserts an old-shape product caught it before anything shipped. Lesson: during an expand, "missing" must stay missing.
- Deploy 2 on the dev database: **100,000 products and 224,714 variants filled** in about 8 seconds (batches of 1,000).
- Deploy 3: the same numbers cleaned in about 7 seconds; then 0 documents still had the old fields.
- After each deploy we checked that `hasDiscount` matched the real discounts: **0 products wrong** out of 100,000.
- In deploy 3 the type checker found every leftover use of the old shape for us (only some unit tests). A test also reads the files that handle stored data and fails if they name the old fields again.
- Orders were not touched: they still store `discountType`/`discountValue` in each line, as a snapshot.
