# Phase 2: Cart

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 1](./phase-1-fix-existing-bugs.md) **merged into `master`**: this phase reuses its test harness, transactions, atomic updates, `MongooseSchema.Types.ObjectId`, and sessions.

## Why we need this phase

Phase 3 (checkout) turns a cart into an order. If the cart is wrong, the order is wrong. And the cart is where the shopper's app and your backend **disagree the most**: the app shows a price from 3 days ago, the product got archived yesterday, the same item is open in two tabs, and the user wasn't even logged in when they started.

The cart looks like simple CRUD: add, update, remove. It isn't. Almost every line of cart code answers one question: **"what if the data changed while the item sat in the cart?"**

| Problem | What goes wrong in real life | What we do |
|---|---|---|
| Guests can't see products | `GET /products` needs a JWT today, so a guest can't browse, let alone add to cart. Drafts are visible to every logged-in user | **Storefront reads:** public, published-only endpoints |
| The client sends a price | A modified app sends `"price": 1`, and you sell a laptop for 1 piaster | The cart stores **only `variantId` + `quantity`**. Prices always come from the DB |
| The price changed after "add to cart" | The shopper saw 150 EGP; now it's 180. Silently charging 180 = angry customer and a support ticket | Store `priceAtAdd`, **recompute on every read**, and return a **"price changed"** notice |
| The product was archived or ran out | The cart still shows it; checkout fails later with a confusing error | Validate on read; mark the item `unavailable` / `insufficient_stock` |
| Two tabs add the same item at once | Two separate lines for the same variant (a duplicate) | **Atomic** update: `$inc` on the existing line, or `$push` only if the line doesn't exist yet |
| A guest adds items, then logs in | The guest cart is lost, or the items get doubled | A **merge rule**, in a **transaction**, run **once** |
| Guest carts are never deleted | Millions of abandoned carts fill the DB | **TTL index** with a sliding expiry date |
| Someone guesses another guest's cart id | They can read and change a stranger's cart (**IDOR**) | Guest carts use a **random secret token**, not a guessable id |
| Showing a cart with 20 items | 20 separate DB queries (the **N+1** problem) | **One** query with `$in` for all variants |

### What we will NOT do in the cart (and why)

**We won't reserve stock when an item is added to the cart.** If adding to cart locked stock, a bot (or many shoppers who never come back) could "buy out" your inventory without paying. Shops check stock when you add (to give quick feedback) and **again at checkout**, and they reserve **only at checkout** (Phases 3 and 4). The cart is a **wish list with quantities**, not a promise.

---

## Order of work

```
Step 0  Branch + prerequisites
Step 1  Storefront reads (public, published-only)   ~half day
Step 2  Cart schema (embedding, indexes)            ~half day
Step 3  Who owns the cart? (user vs guest token)    ~half day
Step 4  Add / update / remove (atomic)              ~1 day
Step 5  Reading the cart (recompute, notices)       ~1 day
Step 6  Merge the guest cart on login               ~half day
Step 7  Expiry and cleanup (TTL)                    ~1 hour
```

Same rule as Phase 1: **write the test first, watch it fail, then make it pass.**

---

## Step 0: Branch and prerequisites

```bash
git checkout master && git pull
git checkout -b phase-2/cart
npm run test:e2e        # all Phase 1 tests must pass before you start
```

New module: `src/cart/` (`cart.module.ts`, `cart.controller.ts`, `cart.service.ts`, `schemas/cart.schema.ts`, `dto/`). Register it in `AppModule`.

---

## Step 1: Storefront reads (what a shopper is allowed to see)

### The problem
Today, every `/products` and `/categories` route has `@UseGuards(JwtAuthGuard, RolesGuard)` at the class level:
- **Guests can't browse at all**, so a guest cart is pointless.
- **Any logged-in user sees drafts and archived products**, because the admin list returns every status.

The admin dashboard and the shopper app need **different views of the same data**.

### What to build
A separate, public, read-only controller, for example `StorefrontController` at `/store`:

| Route | Returns |
|---|---|
| `GET /store/products` | Only `status: published` products, with only `isActive: true` variants, paginated, with filters |
| `GET /store/products/:slug` | One published product by **slug** (shop URLs use slugs, not ids) → 404 if draft/archived |
| `GET /store/categories/tree` | The category tree |

- Reuse `ProductsService` logic, but **force** `status: published` in the service. Never trust a `status` query parameter here.
- Don't expose admin-only fields (`lowStockThreshold`, inventory movements, `createdBy`).
- Leave the admin routes as they are (JWT + roles).

### Decision to understand: separate controller vs `@Public()` decorator
You could add a `@Public()` decorator to existing routes. But the admin `GET /products` returns **drafts** and admin fields, so making it public would leak them. **Different audiences = different endpoints (and DTOs).** It's the same idea as `RegisterDto` vs `CreateUserDto` in Phase 1.

### Tests
- A guest (no token) can list products → only published ones appear.
- `GET /store/products/<draft-slug>` → 404.
- An inactive variant of a published product is not in the response.

---

## Step 2: The cart schema (embedding vs referencing)

### Decision: embed the items
In MongoDB you choose between:
- **Referencing:** a separate `cart_items` collection, one document per line.
- **Embedding:** an `items` array **inside** the cart document.

For a cart, **embed**. The items are always read and written together with their cart, a cart has a bounded size (we'll cap it at 50 lines), and one document = **one atomic update**, so no transaction is needed for single-cart changes.
(*When NOT to embed:* lists that grow without limit, like a product's reviews or a user's orders. A MongoDB document has a **16 MB** limit, and huge arrays make every update slow.)

```ts
@Schema({ _id: false })
class CartItem {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'ProductVariant', required: true })
  variant!: Types.ObjectId;

  @Prop({ required: true, min: 1, validate: { validator: Number.isInteger } })
  quantity!: number;

  /** Effective price (minor units) when it was added, ONLY to detect changes. */
  @Prop({ required: true, validate: integerMinorUnits })
  priceAtAdd!: number;

  @Prop({ type: Date, default: () => new Date() })
  addedAt!: Date;
}

@Schema({ timestamps: true, collection: 'carts' })
export class Cart {
  /** Set for a logged-in user's cart. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  user!: Types.ObjectId | null;

  /** SHA-256 of the guest token (guest carts only). Never the token itself. */
  @Prop({ type: String, default: null, select: false })
  guestTokenHash!: string | null;

  @Prop({ type: [CartItemSchema], default: [] })
  items!: CartItem[];

  /** Sliding expiry: pushed forward on every change (Step 7). */
  @Prop({ type: Date, required: true })
  expiresAt!: Date;
}
```
⚠️ Remember Phase 1: **`MongooseSchema.Types.ObjectId`**, not `Types.ObjectId` (that one silently becomes `Mixed`).

### Indexes (and a classic trap)
```ts
// One cart per user. But guest carts have user: null...
CartSchema.index(
  { user: 1 },
  { unique: true, partialFilterExpression: { user: { $type: 'objectId' } } },
);
CartSchema.index(
  { guestTokenHash: 1 },
  { unique: true, partialFilterExpression: { guestTokenHash: { $type: 'string' } } },
);
CartSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
```
**The trap:** a plain `unique: true` on `user` would allow only **one** guest cart in the whole database, because every guest cart has `user: null`, and `null` counts as a value in a unique index. A **partial index** only covers documents that match the filter, here only real users.

*Lesson:* the unique index is also your **race-condition guard**. If two requests try to create "the cart for user X" at the same time, the database rejects the second one (`E11000`) instead of creating two carts.

---

## Step 3: Who owns this cart? (logged-in user vs guest)

### Identifying a guest
- On the **first** add-to-cart without a JWT, the server creates a guest cart and returns a **guest token**: `randomBytes(32).toString('base64url')`.
- The app stores it and sends it on every cart request in a header: `X-Cart-Token: <token>`.
- The DB stores only the **SHA-256 hash**, exactly like refresh tokens in Phase 1 Step 6 (same reasons).

**Why not just use the cart's ObjectId as the guest id?** ObjectIds are **not secret**: they're built from a timestamp + counter, so they're partly predictable. If the cart id **is** the key, a predictable id is an **IDOR** hole: anyone could read or modify someone else's cart. *An id identifies a thing. A secret token proves you're allowed to touch it.*

**Why a header and not a cookie?** The main client is a Flutter **mobile** app, where headers are simpler. (A web shop would usually use an `httpOnly` cookie. Then CORS `credentials: true` from Phase 1 matters.)

### An "optional" auth guard
Cart routes must work **with or without** a JWT. `JwtAuthGuard` rejects requests without a token, so create `OptionalJwtAuthGuard`:
```ts
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<T>(err: unknown, user: T): T | null {
    return user || null;   // no/invalid token => guest, not 401
  }
}
```
⚠️ Think about it: should an **expired** token mean "guest" or "401"? If you silently treat it as a guest, the logged-in user suddenly sees an **empty** cart. Better: no `Authorization` header → guest; header present but invalid → **401**, so the app refreshes its token. Implement that difference.

### Resolving the cart (one place in the service)
```
if (user)           → cart where { user: userId }          (create if missing)
else if (cartToken) → cart where { guestTokenHash: hash }  (404 if unknown/expired)
else                → no cart yet (GET returns an empty cart; the first add creates one)
```
**Create-if-missing must be atomic too:** use `findOneAndUpdate({ user }, { $setOnInsert: {...} }, { upsert: true, new: true })`. Don't do "find, then create if null". That's the Phase 1 read-then-act race again, and two parallel requests would both try to create the cart.

---

## Step 4: Add, update, remove (atomic, never trust the client)

### Endpoints
| Method | Path | Body | Effect |
|---|---|---|---|
| `GET` | `/cart` | — | The cart, recomputed (Step 5) |
| `POST` | `/cart/items` | `{ variantId, quantity }` | Add (or increase if already in the cart) |
| `PATCH` | `/cart/items/:variantId` | `{ quantity }` | Set the quantity (0 = remove) |
| `DELETE` | `/cart/items/:variantId` | — | Remove the line |
| `DELETE` | `/cart` | — | Empty the cart |

The DTO has **only** `variantId` and `quantity`: no price, no name. With `whitelist: true`, an extra `price` field is dropped. **Write a test that sends `price: 1` and checks the cart ignores it.**

### Validation on add/update
1. Variant exists, `isActive: true`, and its product is `published` → otherwise `400 Product not available`
2. `quantity` is an integer, 1–99 (a sane per-line maximum)
3. New total quantity for that variant ≤ **current stock** → otherwise `400` with the available amount. (This is feedback only, **not** a reservation.)
4. The cart has at most **50 lines**

### The race: two tabs add the same variant at once
Naive code:
```ts
const cart = await cartModel.findOne(...);            // READ
const line = cart.items.find(i => i.variant.equals(v)); 
if (line) line.quantity += q; else cart.items.push(...); // CHANGE in JS
await cart.save();                                     // WRITE
```
Two parallel requests both read "no line yet" and both push, which gives **two lines** for one variant (or a lost quantity). Same disease as Phase 1 Step 3, and the same medicine: **atomic updates**.

```ts
// 1) If the line exists, increase it atomically.
const inc = await cartModel.updateOne(
  { _id: cartId, 'items.variant': variantId },
  { $inc: { 'items.$.quantity': quantity }, $set: { expiresAt } },
);

// 2) Otherwise push a NEW line, but only if it's still not there.
if (inc.matchedCount === 0) {
  const push = await cartModel.updateOne(
    { _id: cartId, 'items.variant': { $ne: variantId } },   // <- the guard
    { $push: { items: { variant: variantId, quantity, priceAtAdd } }, $set: { expiresAt } },
  );
  // 3) Lost the race (another request pushed it first): go back to step 1.
  if (push.matchedCount === 0) { /* retry the $inc once */ }
}
```
- `items.$` = "the array element that matched the filter" (the **positional operator**).
- The `$ne` guard makes "push if absent" **one atomic operation**.

**Test it like Phase 1:** 10 parallel `POST /cart/items` for the same variant, quantity 1 → exactly **one line** with quantity **10**.

**Max-quantity check under concurrency:** "stock ≤ 10" checked in JS before the `$inc` has the same race. For the cart that's acceptable, because it's only feedback and checkout re-checks. *Knowing when a race is harmless is also a skill.* Write that decision down in the code.

---

## Step 5: Reading the cart (the source of truth is the database)

`GET /cart` never returns stored prices as truth. It **recomputes** every time:

1. Load the cart.
2. Load **all** its variants **and** their products in **one or two queries** (`find({ _id: { $in: ids } })`). Never one query per item (that's the **N+1 problem**: 50 items = 51 queries).
3. For each line, compute the current **effective price** with the same discount logic as the products module. Reuse it; don't copy-paste it. Extract `computeEffectivePrice()` into a shared helper if needed.
4. Build each line's **status** and a list of **notices**:

| Situation | Line status | Notice for the app |
|---|---|---|
| All fine | `ok` | — |
| `effectivePrice !== priceAtAdd` | `ok` | `PRICE_CHANGED` with old and new price |
| Stock < quantity (but > 0) | `insufficient_stock` | `QUANTITY_EXCEEDS_STOCK` with available amount |
| Stock = 0 | `out_of_stock` | `OUT_OF_STOCK` |
| Variant inactive / product not published / deleted | `unavailable` | `ITEM_UNAVAILABLE` |

5. Totals, **in integers (minor units)**, counting only `ok` lines:
```json
{
  "items": [ { "variantId": "...", "name": "...", "options": { "size": "M" },
               "quantity": 2, "unitPrice": 15050, "lineTotal": 30100, "status": "ok" } ],
  "notices": [ { "code": "PRICE_CHANGED", "variantId": "...", "oldPrice": 14000, "newPrice": 15050 } ],
  "subtotal": 30100,
  "itemCount": 2,
  "currency": "EGP"
}
```
**Should reading the cart also fix it** (update `priceAtAdd`, remove unavailable lines)? Usually **no**: a `GET` should not change data (GET must be **safe**; caches and retries assume it). Show the notices, and let the user act or let checkout decide. When the user next **changes** that line, `priceAtAdd` is updated.

Notice **codes** (not just English sentences) let the Flutter app show its own translated messages (Arabic/English).

---

## Step 6: Merge the guest cart on login

### The scenario
A guest adds 2 items, then logs in. The user **already** has a cart from last week with 1 item (one of them the same variant). What should the cart contain now?

### Write the rule down first (a business decision, not just code)
- Same variant in both carts → **sum** the quantities, **capped** at stock and at 99.
- Lines only in one cart → keep them.
- More than 50 lines → keep the user's lines first, then the newest guest lines.
- After merging, **delete** the guest cart.

### Endpoint
`POST /cart/merge` with a JWT **and** `X-Cart-Token`. The app calls it right after login (or register).
*Alternative:* do it inside `POST /auth/login`. But then the auth module depends on the cart module, and a cart bug could break login. Keeping them separate is a common design choice. Discuss it.

### The problems
1. **Two documents change** (user cart updated, guest cart deleted) → **transaction** (Phase 1, Step 4).
2. **The app retries the request** (timeout after the server already merged). The second call must not add the items **again**. → Because the guest cart is deleted in the same transaction, the retry finds no guest cart and does nothing (`200` with the current cart). This is your first **idempotent** endpoint by design. Phase 3 needs this idea for checkout.
3. **Someone sends another person's guest token.** They can only merge a cart whose secret token they have. Possessing the token = permission. Keep tokens out of logs.

### Tests
- Guest cart `{A: 2, B: 1}` + user cart `{A: 1, C: 1}` → `{A: 3, B: 1, C: 1}`, guest cart gone.
- Same merge called twice → the second call changes nothing.
- A sum above stock gets capped, with a notice.

---

## Step 7: Expiry and cleanup (TTL)

- **Guest carts** expire after **7 days** without changes; **user carts** after **60 days**.
- On every change, push `expiresAt` forward (`$set: { expiresAt }` in each update). That's a **sliding expiration**.
- MongoDB's TTL monitor deletes expired documents **in the background, about once a minute**. Don't rely on exact timing; a cart can live a little after `expiresAt`. In code, also treat a cart with `expiresAt < now` as gone.
- A TTL index needs a **Date** field; strings or numbers are silently ignored.

**Test:** create a cart with `expiresAt` in the past and check `GET /cart` with its token → treated as missing. (Don't wait for the TTL monitor in tests; test **your** logic.)

---

## Contract for the Flutter app

- Store `X-Cart-Token` after the first add-to-cart when logged out; send it on every cart request.
- After login/register: call `POST /cart/merge` with both the JWT and the cart token, then **delete** the stored cart token.
- Show notices by **code**; prices are integers in piasters (format as `price / 100`).
- After a `401` on a cart call with a JWT, refresh the token and retry. Don't silently fall back to a guest cart.

---

## Common errors and what they mean

| Error | Cause | Fix |
|---|---|---|
| `E11000 duplicate key … user_1 dup key: { user: null }` | Plain unique index on `user`; the second guest cart collides on `null` | Partial unique index (`partialFilterExpression`) |
| Two lines for the same variant | Read-modify-write in JS | Atomic `$inc` with `items.$` + guarded `$push` with `$ne` |
| `The positional operator did not find the match needed from the query` | `items.$` used but the filter has no `items.variant` condition | Put the array condition in the filter |
| Guest gets someone else's cart | Cart looked up by a guessable id | Secret random token, stored hashed |
| Logged-in user suddenly sees an empty cart | Expired JWT treated as "guest" | Header present + invalid → 401, not guest |
| Cart page is slow with many items | One query per item (N+1) | One `$in` query for variants, one for products |
| Expired carts are not deleted | `expiresAt` isn't a `Date`, or the TTL index is missing | Store a real `Date`; check `getIndexes()` |
| Merge doubles the quantities on retry | Guest cart not deleted in the same transaction | Merge + delete in one transaction |
| Reference fields stored as strings | `type: Types.ObjectId` | `MongooseSchema.Types.ObjectId` (Phase 1 finding) |

---

## Questions that came up

**"Users may add many items. Isn't referencing a better fit than embedding?"**
Ask *how many, at most?* A cart is capped at 50 lines × ~100 bytes ≈ 5 KB, against a 16 MB document limit. Embedding gives one read, one atomic update, no transaction, and no orphan items when the TTL deletes the cart. Reference instead when a list grows **without limit** (order history, reviews, messages) or its items live their own life.
*In MySQL* there's no embedding: `carts` + `cart_items` with `PRIMARY KEY (cart_id, variant_id)`, `ON DELETE CASCADE`, and an atomic `INSERT … ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)` for the two-tabs race. Note the difference: a MySQL `UNIQUE` index allows many `NULL`s, so MySQL doesn't need the partial index that MongoDB does.

**"When a cart expires, is it deleted or kept as expired?"**
**Deleted.** The TTL monitor (about once a minute, not exact) removes the document. If you ever need abandoned-cart emails or analytics, act **before** expiry (a Phase 5 job) or copy the cart elsewhere, because a TTL index keeps no history. MySQL has no TTL: a scheduled `DELETE … WHERE expires_at < NOW() LIMIT 1000` in batches does the same job.

## What actually happened when we built it

1. **OrbStack wasn't running after a restart**, so all 29 existing tests timed out after 30 s each. *A "every test fails the same way" result usually means infrastructure, not code.* `open -a OrbStack` + `npm run db:up` fixed it, and the data survived in the Docker volumes.
2. **The price math was private to `ProductsService`.** Instead of copying `computeEffectivePrice()` into the cart, it moved to `src/products/pricing.ts`, used by both. *Two copies of business rules always drift apart.*
3. **All 22 cart tests passed on the first run.** That's suspicious, so the "constant number of queries" test was checked: it only asserted `≤ 3`, which a broken counter (0 queries) would also pass. Adding `≥ 3` proved the counter works (exactly 3: cart, variants, products). *A test that can't fail proves nothing.*
4. **Atomic limits, not only atomic quantities.** The per-line max went into the `$inc` filter (`quantity: { $lte: 99 - q }`) and the line limit into the `$push` filter (`'items.49': { $exists: false }`), so the database enforces both even under concurrency. The stock check stays a plain read (feedback only), and the code says so.
5. **Concurrent first adds for a user** go through an upsert; the partial unique index is the last line of defense (E11000 → read the cart the other request created). The test with 10 parallel first adds ends with exactly **one** cart.
6. **Merge inside a transaction can run twice** (automatic retries), so the notice list is reset at the start of the callback. Otherwise a retried transaction would report every notice twice.
7. **Lint:** the test override from Phase 1 got two more rules (`no-unsafe-call`, `no-unsafe-return`) for `.find()` on untyped response bodies; 4 real unnecessary type assertions in the service were removed.
8. **Checked on the real app:** the storefront hides stock counts, a client-sent `price: 1` was ignored, merge worked, and the old guest token returns 404 afterwards.

## Done checklist

- [x] Guests can browse `/store/*`; drafts, archived products and inactive variants never appear
- [x] Cart DTOs accept only `variantId` + `quantity`; a test proves a sent `price` is ignored
- [x] Partial unique indexes: many guest carts allowed, one cart per user enforced by the DB
- [x] Guest token: random, sent as `X-Cart-Token`, stored as SHA-256 only
- [x] No token → guest; invalid token → 401
- [x] 10 parallel adds of the same variant → one line with the summed quantity
- [x] `GET /cart` recomputes prices and shows `PRICE_CHANGED`, `OUT_OF_STOCK`, `ITEM_UNAVAILABLE` notices; totals are integers; 3 queries regardless of item count
- [x] Merge follows the written rule, runs in a transaction, and is safe to call twice
- [x] TTL index on `expiresAt` with sliding expiry; expired carts are treated as missing
- [x] `docs/07-cart.md` written
- [ ] Flutter contract shared with the Flutter developer
- [ ] PR merged into `master`

## Concepts you should be able to explain after this phase

- Why the cart stores only ids and quantities, and why prices are recomputed on every read
- Why stock is checked but **not reserved** in the cart
- Embedding vs referencing in MongoDB, and the 16 MB document limit
- Partial unique indexes, and why `null` breaks a plain unique index
- The positional operator `$`, and "push if absent" with a `$ne` guard
- The N+1 query problem and how `$in` fixes it
- Why GET requests should be **safe** (no changes) and what **idempotent** means
- IDs vs secret tokens (IDOR)
- Sliding expiration with TTL indexes, and why the TTL monitor isn't exact
- Separating admin and storefront endpoints for different audiences
