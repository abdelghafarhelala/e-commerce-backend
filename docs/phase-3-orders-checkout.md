# Phase 3: Orders and checkout ⭐

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 2](./phase-2-cart.md) merged: checkout turns the **cart** into an **order**, reusing the cart's recompute logic, the atomic stock update from Phase 1, and transactions.

## Why we need this phase

Checkout is the most important endpoint of a shop. It's the moment money and stock change hands, and it's where **every lesson so far meets in one request**:

| Earlier lesson | Where it comes back in checkout |
|---|---|
| Atomic conditional `$inc` (Phase 1) | Taking stock for **several** variants without overselling |
| Transactions (Phase 1) | Stock + order + ledger + empty cart: **all or nothing** |
| Integer money (Phase 1) | Order totals, shipping fee, what the customer is charged |
| Recompute from the source of truth (Phase 2) | The price you charge is the price **now**, not the one in the cart |
| Idempotent merge (Phase 2) | A retried checkout must not create a second order |
| IDOR / secret tokens (Phase 2) | A user must never read another user's order |

And it brings new problems that every backend team deals with:

| Problem | What goes wrong in real life | What we do |
|---|---|---|
| **Double submit / retry** | The app times out, the user taps "Place order" again → **two orders, two charges** | **Idempotency key** in a header + a unique index |
| **Overselling across several items** | Item A is taken, item B is out of stock → order fails, but A's stock is already gone | All stock updates in **one transaction** |
| **The price changed since the cart was shown** | The customer saw 150 EGP, you charge 180 | The app sends the **total it showed**; if the server's total differs → `409`, the user must confirm |
| **The product changes after the order** | Renamed or repriced next month, so old invoices show the wrong name/price | **Snapshot** everything into the order |
| **Status chaos** | An admin marks a **cancelled** order as **delivered**; two admins change the same order at once | A **state machine** + atomic transitions |
| **Ugly or guessable order numbers** | `6b0c0ad0…` on the phone with support; sequential ObjectIds leak your sales volume | Readable numbers from an **atomic counter** |
| **Cancel without returning stock** | Stock is lost forever; the ledger no longer explains it | Cancel + stock return + movement in **one transaction** |
| **IDOR on orders** | `GET /orders/<someone else's id>` shows their name, address, phone | Always filter by the owner; answer **404**, not 403 |

**Scope:** payment is **Cash on Delivery** only in this phase. Online payments (Paymob/Stripe, webhooks) are Phase 4, and the design here leaves room for them. **Guest checkout** is out of scope: the user must be logged in (the guest cart is merged at login, from Phase 2).

---

## Order of work

```
Step 0  Branch + prerequisites
Step 1  Address book                              ~half day
Step 2  Order schema (snapshots, embedded items)  ~half day
Step 3  Order numbers (atomic counter)            ~2 hours
Step 4  Checkout: the transaction                 ~2 days
Step 5  Idempotency keys                          ~1 day
Step 6  The order state machine                   ~1 day
Step 7  Cancel and return stock                   ~half day
Step 8  Reading orders (customer + admin, IDOR)   ~half day
```

Same rule as always: **test first, watch it fail, then make it pass.**

---

## Step 0: Branch and prerequisites

```bash
git checkout master && git pull
git checkout -b phase-3/orders-checkout
npm run db:up && npm run test:e2e     # all 57 tests green before you start
```

New modules: `src/addresses/` and `src/orders/` (orders contains the checkout). Add `SHIPPING_FEE` and `FREE_SHIPPING_THRESHOLD` (integers, piasters) to `env.validation.ts` and `.env.example`.

---

## Step 1: The address book

### What to build
| Method | Path | Notes |
|---|---|---|
| `GET` | `/addresses` | The current user's addresses |
| `POST` | `/addresses` | `{ fullName, phone, governorate, city, street, building?, floor?, apartment?, landmark?, isDefault? }`, max **10** per user |
| `PATCH` | `/addresses/:id` | Only the owner's address (else 404) |
| `DELETE` | `/addresses/:id` | Only the owner's address |
| `POST` | `/addresses/:id/default` | Make it the default |

### The problem: "exactly one default address"
Naive code: "set all my addresses to `isDefault: false`, then set this one to `true`" is **two writes**. Two parallel requests can end with **two defaults**, or none if one fails in between.

**Fix:** let the database enforce the rule with a **partial unique index**, the same tool you used for carts:
```ts
AddressSchema.index(
  { user: 1 },
  { unique: true, partialFilterExpression: { isDefault: true } },
);
```
"At most one document per user where `isDefault` is true." Then switch the default inside a **transaction** (unset the old one, set the new one). If a race slips through, the index rejects it with `E11000` instead of storing bad data.

### Validation
Egyptian phone numbers (`^01[0125]\d{8}$` or international `+201…`), governorate from a fixed list (an enum, so shipping fees per governorate are possible later), lengths on every text field.

*In MySQL:* a partial unique index doesn't exist. The classic trick is a generated column `default_flag = IF(is_default, 1, NULL)` with `UNIQUE (user_id, default_flag)`, because MySQL's `UNIQUE` allows many `NULL`s.

---

## Step 2: The order schema (snapshots)

### The core idea: an order is a historical record
A product is **live data**: it gets renamed, repriced, archived, deleted. An order is a **record of what happened**: "on 13 Dec, this customer bought 2 × *Blue Shirt (M)* at 150.50 EGP, shipped to *this* address". If the order only stored `variantId` and looked up the name and price later, every old order and invoice would change when the product changes. That's wrong, and in many countries illegal for invoices.

So the order **copies (snapshots)** everything it needs at checkout time:

```ts
@Schema({ _id: false })
class OrderItem {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'ProductVariant', required: true })
  variant!: Types.ObjectId;              // kept for links/analytics only
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Product', required: true })
  product!: Types.ObjectId;

  // --- snapshot: never re-read from the catalog ---
  @Prop({ required: true }) name!: string;
  @Prop({ required: true }) sku!: string;
  @Prop({ type: Object, default: {} }) options!: Record<string, string>;
  @Prop() image?: string;
  @Prop({ required: true, validate: integerMinorUnits }) unitPrice!: number;   // before discount
  @Prop({ type: Object, default: null }) discount!: { type: string; value: number } | null;
  @Prop({ required: true, validate: integerMinorUnits }) finalUnitPrice!: number;
  @Prop({ required: true, min: 1 }) quantity!: number;
  @Prop({ required: true, validate: integerMinorUnits }) lineTotal!: number;
}

@Schema({ timestamps: true, collection: 'orders' })
export class Order {
  @Prop({ required: true, unique: true }) orderNumber!: string;      // ORD-2026-000123
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, index: true })
  user!: Types.ObjectId;
  @Prop({ type: [OrderItemSchema], required: true }) items!: OrderItem[];
  @Prop({ type: ShippingAddressSchema, required: true }) shippingAddress!: ShippingAddress; // snapshot
  @Prop({ required: true, validate: integerMinorUnits }) subtotal!: number;
  @Prop({ required: true, validate: integerMinorUnits }) shippingFee!: number;
  @Prop({ required: true, validate: integerMinorUnits }) total!: number;
  @Prop({ required: true, default: 'EGP' }) currency!: string;
  @Prop({ type: String, enum: PaymentMethod, required: true }) paymentMethod!: PaymentMethod;
  @Prop({ type: String, enum: OrderStatus, required: true, index: true }) status!: OrderStatus;
  @Prop({ type: [StatusChangeSchema], default: [] }) statusHistory!: StatusChange[];
  @Prop({ required: true }) idempotencyKey!: string;
  @Prop({ required: true }) requestHash!: string;                     // Step 5
  @Prop() notes?: string;
}
OrderSchema.index({ user: 1, idempotencyKey: 1 }, { unique: true });
OrderSchema.index({ user: 1, createdAt: -1 });                        // "my orders"
OrderSchema.index({ status: 1, createdAt: -1 });                      // admin lists
```

**Embed the items again?** Yes, by the same test as the cart: bounded (a cart has at most 50 lines, and an order comes from a cart), always read with the order, and **never changed after creation**. Status changes don't touch the items.

**The address is copied too**, not referenced. If the user edits or deletes their address tomorrow, the order must still show where it was shipped.

*In MySQL:* `orders` + `order_items` tables, with the snapshot columns on `order_items`. `order_items.variant_id` is a foreign key **without** `ON DELETE CASCADE` (or `ON DELETE SET NULL`). Deleting a product must never delete order history.

---

## Step 3: Readable order numbers

`ORD-2026-000123` is what a customer reads to support on the phone. An ObjectId isn't.

### Atomic counter
```ts
// counters: { _id: 'order-2026', seq: 123 }
const counter = await counterModel.findOneAndUpdate(
  { _id: `order-${year}` },
  { $inc: { seq: 1 } },
  { upsert: true, new: true },
);
const orderNumber = `ORD-${year}-${String(counter.seq).padStart(6, '0')}`;
```
One atomic `$inc` with `upsert`, so two parallel checkouts never get the same number (the same tool as Phase 1). A new counter starts automatically each year.

### Decision: inside or outside the checkout transaction?
- **Inside:** if checkout fails, the number is rolled back, so there are **no gaps**. But every checkout writes the **same counter document**, so parallel checkouts collide (`WriteConflict`) and retry. The counter becomes a **hot spot** that limits how many orders per second you can take.
- **Outside (before the transaction):** no contention, but a failed checkout "burns" a number, so there are **gaps** (…122, 124…).

Most shops choose **outside**: gaps in *order* numbers are harmless. (Tax *invoice* numbers often must have no gaps. That's a separate sequence, assigned when the invoice is issued.) Write the decision in a code comment.

### Don't leak your sales volume
Sequential numbers tell competitors how many orders you get per day (order 1,000 on Monday, 1,300 on Friday). Acceptable for this project; mention it. Some shops add a random part (`ORD-26-7K3Q9X`).

*In MySQL:* `AUTO_INCREMENT` already gives atomic, unique numbers, with the same gap behavior: a rolled-back insert still uses up its id.

---

## Step 4: Checkout (the transaction)

### Endpoint
```http
POST /checkout
Authorization: Bearer <token>
Idempotency-Key: 6f1c2b7e-…            (Step 5)
{ "addressId": "…", "paymentMethod": "cod", "expectedTotal": 31600, "notes": "Ring twice" }
```

### The flow
```
1. Validate input; load the address (must be the user's → else 404)
2. Load the user's cart and RECOMPUTE it (reuse the Phase 2 cart view logic)
   - empty cart                       → 400 CART_EMPTY
   - any line not "ok"                → 409 CART_NOT_READY + the cart notices
3. Compute totals: subtotal + shipping fee (free above the threshold)
   - total !== expectedTotal          → 409 TOTAL_CHANGED + the new total
4. Get the order number (outside the transaction, Step 3)
5. TRANSACTION:
   a. for each line, sorted by variantId:
        findOneAndUpdate({ _id, isActive: true, stock: { $gte: qty } },
                         { $inc: { stock: -qty } }, { session })
        null → throw → whole transaction rolls back → 409 OUT_OF_STOCK
   b. write one inventory movement per line
        (type: sale, refType: 'order', refId: orderNumber, balanceAfter)
   c. create the order (status: pending, statusHistory: [pending])
   d. empty the cart
6. Return 201 with the order
```

### Why `expectedTotal`? (a pattern you'll see everywhere)
Between "the app showed the total" and "the user tapped Place order", a price may have changed. If the server just charged the new price, the customer pays something they never saw. So the client sends **what it showed**, and the server refuses (`409`) if the real total differs. The app shows the new total and asks the user to confirm again. Payment APIs do the same with an amount the client must confirm.

### Why sort the lines by `variantId`?
Two checkouts contain the same two variants in opposite order: checkout 1 updates A then B, checkout 2 updates B then A. In SQL that's the classic **deadlock** (each waits for the lock the other holds). MongoDB detects the conflict and aborts one transaction (`WriteConflict`, which is retried), but the retries waste time under load. **Always touching shared rows in the same order** is the standard prevention in every database. You'll meet it again in Phase 12.

### What the transaction protects you from
Test each case and check the database afterwards, not just the HTTP status:

| Scenario | Correct result |
|---|---|
| Line 2 is out of stock | No order; line 1's stock **unchanged**; cart **unchanged** |
| The order insert fails (e.g. duplicate idempotency key) | No stock taken, no movements |
| **50 users** check out at the same moment for a product with **stock 10** | Exactly **10 orders**, stock **0**, 10 sale movements, 40 × `409 OUT_OF_STOCK` |

The last test is the "done when" of the whole roadmap phase. It combines Phase 1's atomic update with this phase's transaction.

### The usual transaction traps (from Phase 1)
`{ session }` on **every** query inside; `create([doc], { session })` (array form); no `Promise.all` inside the session; no side effects inside (the callback can be **retried**: no emails, no HTTP calls). "Send the order confirmation email" happens **after** commit, and in Phase 5 it moves to a queue.

*In MySQL:* `START TRANSACTION`, then for each line `UPDATE product_variants SET stock = stock - ? WHERE id = ? AND stock >= ?` (check affected rows = 1), `INSERT INTO orders …`, `INSERT INTO order_items …`, `DELETE FROM cart_items WHERE cart_id = ?`, `COMMIT`. The alternative is `SELECT … FOR UPDATE` to lock the rows first, then check and update. Both are correct; the conditional `UPDATE` needs fewer round trips.

---

## Step 5: Idempotency keys (no double orders)

### The problem
The app sends `POST /checkout`. The server creates the order, but the response is lost (bad mobile network, timeout). The app (or the user, tapping again) **retries**. Without protection: **two orders**, two deliveries, an angry customer.

`POST` is not idempotent by nature. You make it idempotent with a **key chosen by the client**:
- The app generates a **UUID per checkout attempt** (when the user opens the checkout screen) and sends it as `Idempotency-Key`.
- It **reuses the same key** for every retry of that attempt.
- It generates a **new** key only for a new attempt (for example after the cart changes).

### Server rules
| Situation | Response |
|---|---|
| New key | Run checkout, store the key on the order |
| Same key, **same** request body, order exists | Return the **existing order** (`200`, not a new one) |
| Same key, **different** body | `422 IDEMPOTENCY_KEY_REUSED`: the client has a bug |
| Same key, first request **still running** | Waits (the transaction retries on the write conflict), then returns the **first request's order**. See "What actually happened" #3 |
| Missing key | `400` (required on `/checkout`) |

- **Unique index `{ user, idempotencyKey }`** is the real guard: if two identical requests run at the **same time**, both pass the "does an order with this key exist?" check, but only one insert succeeds. The other gets `E11000` → its transaction rolls back (stock is returned automatically) → it answers with the order the winner created.
- **`requestHash`** = SHA-256 of the important body fields (`addressId`, `paymentMethod`, `expectedTotal`). It detects "same key, different request".
- Scope the key **per user**, so another user can't "use up" your key.

Stripe, Paymob, PayPal and almost every payment API work exactly like this. Learning it here makes Phase 4 much easier.

### Tests
- Same key, sent twice in sequence → one order, both responses have the same `orderNumber`.
- Same key, **5 requests in parallel** → one order, stock taken **once**.
- Same key, different `addressId` → 422.

---

## Step 6: The order state machine

### The states
```
                ┌──────────► cancelled ◄──────────┐
                │                ▲                 │
pending ──► confirmed ──► processing ──► shipped ──► delivered ──► returned
```
| From | Allowed next | Who |
|---|---|---|
| `pending` | `confirmed`, `cancelled` | admin; customer can cancel |
| `confirmed` | `processing`, `cancelled` | admin; customer can cancel |
| `processing` | `shipped`, `cancelled` | admin |
| `shipped` | `delivered` | admin |
| `delivered` | `returned` | admin |
| `cancelled`, `returned` | — (final) | — |

(Phase 4 adds `awaiting_payment` → `pending` for online payments. A table like this makes that a one-line change.)

### Code shape
```ts
const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'cancelled'],
  ...
};
```
**One** function, `transition(orderId, to, actor, reason?)`, does every status change. No other code is allowed to set `status`. It:
1. Rejects `to` if it's not in `TRANSITIONS[current]` → `409 INVALID_STATUS_TRANSITION`.
2. Updates **atomically**, with the expected current status **in the filter**:
   ```ts
   findOneAndUpdate(
     { _id: orderId, status: from },
     { $set: { status: to }, $push: { statusHistory: { from, to, at: new Date(), by: actorId, reason } } },
   )
   ```
   Two admins clicking at the same time ("ship" and "cancel"): only the first update matches `status: from`. The second gets `null` → 409, with the order's real current status. Same pattern as the inventory fix (Phase 1) and the refresh token (Phase 1, Step 6).
3. Records **who** changed it and **why** in `statusHistory`. Support will ask "who cancelled this?" on day one.

### Endpoints
- `PATCH /admin/orders/:id/status` `{ status, reason? }`, admin only.
- `POST /orders/:id/cancel` `{ reason? }`, customer, own order only (Step 7).

---

## Step 7: Cancel and return stock

Cancelling a `pending` or `confirmed` order must:
1. Change the status (`transition`, Step 6)
2. Give the stock back (`$inc: { stock: +qty }` per line)
3. Write a movement per line (`type: return`, `refType: 'order'`, `refId: orderNumber`, `reason: 'order cancelled'`)

**All three in one transaction.** A cancelled order whose stock never came back is lost inventory, and the ledger no longer adds up.

**Make it safe to call twice:** the transition's filter (`status: from`) means a second cancel finds nothing to update → `409` (or return the already-cancelled order), and stock is **not** returned twice. **Test it:** cancel twice → stock goes back exactly once.

**Who may cancel:**
- The customer: only their own order (filter by `user`), only from `pending` or `confirmed`.
- An admin: also from `processing`.
- `shipped` → can't be cancelled; that's a **return** (`delivered → returned`). For this phase, a return doesn't put stock back automatically: a human inspects the item first. Write that rule down.

---

## Step 8: Reading orders (and IDOR)

### Customer
| Method | Path | Notes |
|---|---|---|
| `GET` | `/orders` | Own orders, newest first, paginated |
| `GET` | `/orders/:orderNumber` | Own order by **order number** |
| `POST` | `/orders/:orderNumber/cancel` | Step 7 |

**The rule:** every query includes the owner: `findOne({ orderNumber, user: currentUserId })`. Never `findOne({ orderNumber })` followed by an `if (order.user !== me)` check that someone forgets one day. Put it in the query.

**404, not 403**, for someone else's order. 403 says "this order exists, but it's not yours", which leaks information (and sequential order numbers make guessing easy).

### Admin
| Method | Path | Notes |
|---|---|---|
| `GET` | `/admin/orders` | Filter by status, date range, order number, customer email; paginated |
| `GET` | `/admin/orders/:orderNumber` | Any order |
| `PATCH` | `/admin/orders/:orderNumber/status` | Step 6 |

**Test IDOR explicitly:** user B requests user A's order number → 404; user B tries to cancel it → 404, and A's order is unchanged.

---

## Contract for the Flutter app

- **Checkout screen opens → generate a UUID** and keep it while on that screen. Send it as `Idempotency-Key` on every attempt and retry. Make a new one only when the cart or address changes.
- Send `expectedTotal` = the total the user is looking at.
- Handle the `409` codes: `CART_NOT_READY` (show the cart notices), `TOTAL_CHANGED` (show the new total and ask to confirm), `OUT_OF_STOCK` (send the user back to the cart).
- On a network error **after** tapping "Place order": **retry with the same key**. Never create a new key, or you risk two orders.
- Show orders by `orderNumber`; status changes come with `statusHistory`.

---

## Common errors and what they mean

| Error | Cause | Fix |
|---|---|---|
| Two orders from one tap | No idempotency key, or a new key per retry | Client: one key per attempt. Server: unique `{ user, idempotencyKey }` |
| Order created but stock unchanged (or the opposite) | A query inside the transaction is missing `{ session }` | Pass `session` everywhere inside |
| Stock taken for item A, but the order failed on item B | Stock updates outside a transaction | All updates in one transaction |
| Many `WriteConflict` retries under load | Hot counter inside the transaction, or lines updated in random order | Counter outside; sort lines by `variantId` |
| An old order shows a new product name or price | Order items reference the catalog instead of snapshotting | Snapshot name, sku, options, prices, address |
| `delivered` set on a cancelled order | Status set directly, without the state machine | One `transition()` function with the allowed-transitions table |
| Two admins change the same order; the second silently wins | Read-then-write status update | Expected current status in the update filter |
| Stock returned twice | Cancel not tied to the status transition | Transition + stock return in the same transaction; the filter on `status` |
| User sees another user's order | `findById(id)` without the owner | Owner in every query; 404 |
| Customer charged a price they never saw | Server ignores what the client displayed | `expectedTotal` + 409 `TOTAL_CHANGED` |
| Cart emptied but no order | Cart cleared outside the transaction | Clear the cart inside it |

---

## What actually happened when we built it

1. **Errors needed a machine-readable `code`.** The global exception filter only returned `message`, so the Flutter app would have had to compare English sentences. New `ApiException(status, code, message, details)`; the filter adds `code` and puts `details` in `data`. Every older error keeps its exact shape. *Clients branch on codes, never on messages.*
2. **The response interceptor forced 201 on every POST**, so an idempotent replay couldn't answer 200. A handler can now set `res.locals.statusCode`; the interceptor uses it when present.
3. **`REQUEST_IN_PROGRESS` turned out to be unnecessary.** The guide planned a `409` when the same key arrives while the first request is still running. In practice, the second request's transaction hits a **write conflict** on the same stock and order documents, and MongoDB's transaction helper **retries** it. By the time it retries, the first request has committed, the insert fails on the unique `{ user, idempotencyKey }` index, the transaction rolls back (stock untouched), and the request answers with the **winner's order**. The client just gets the same order twice, which is better than a 409. The test (5 parallel requests, one key) proves one order and stock taken once.
4. **Simulating "someone bought it in the meantime".** You can't reliably time two HTTP requests to hit that gap. The test wraps `CartService.getCheckoutCart` with a spy that, right after the cart check, sets the second item's stock to 0. Then it checks that the **first** item's stock (already taken inside the transaction) was put back. *When a race is hard to trigger, inject it.*
5. **The roadmap's "done when" test ran in 0.4 s:** 50 parallel checkouts on stock 10 → exactly **10 orders**, 40 × `409 OUT_OF_STOCK`, stock 0, ledger sums to 0, 40 carts still full. All 40 losers passed the cart check and lost **inside** the transaction. That's proof that the atomic conditional `$inc`, not the earlier check, is what prevents overselling.
6. **The cart check lives in one place.** Checkout reuses `CartService` (`getCheckoutCart`, `emptyInTransaction`) instead of re-implementing "is this line ok?", and both use `products/pricing.ts`. Checkout still re-reads the catalog to snapshot the lines, because the order must store the **base price and discount**, which the cart view doesn't expose.
7. **Checked on the real app:** checkout `201 ORD-2026-000001`; the same key again `200` with the same number; cancel `200`; a later checkout with an empty cart → `CART_EMPTY` (the empty-cart check runs before the total check).

## Done checklist

- [x] Address book with "exactly one default" enforced by a partial unique index (10 parallel switches → one default)
- [x] Orders snapshot items (name, sku, options, image, prices, discount) and the address; a test renames/reprices the product afterwards and the order is unchanged
- [x] Order numbers `ORD-YYYY-NNNNNN` from an atomic counter; the inside/outside decision is in a comment
- [x] Checkout: one transaction for stock + movements + order + cart; a failure on any line leaves stock and cart untouched
- [x] **50 parallel checkouts on stock 10 → exactly 10 orders, stock 0, 10 sale movements**
- [x] `expectedTotal` mismatch → 409 `TOTAL_CHANGED`; not-ok cart lines → 409 `CART_NOT_READY`
- [x] Idempotency: same key twice → one order; 5 parallel requests with one key → one order and stock taken once; same key with a different body → 422
- [x] State machine: invalid transitions → 409; two parallel transitions → only one wins; `statusHistory` records who and why
- [x] Cancel returns stock in the same transaction; cancelling twice (or 5 times in parallel) returns stock once
- [x] IDOR: another user's order → 404 for read and cancel
- [x] `docs/08-orders.md` written
- [ ] Flutter contract shared with the Flutter developer
- [ ] PR merged into `master`

## Concepts you should be able to explain after this phase

- Why an order **snapshots** data instead of referencing the catalog
- Idempotency keys: why the client chooses the key, why it's reused on retry, and why the unique index is the real guard
- The `expectedTotal` pattern, and why the server must refuse to charge a price the customer didn't see
- Why multi-item checkout needs a transaction **and** atomic conditional updates
- Locking shared rows in a consistent order (deadlock prevention)
- Hot spots: why a single counter document limits throughput, and the gaps-vs-contention trade-off
- State machines with atomic transitions (expected state in the filter)
- Why "not found" (404) is safer than "forbidden" (403) for other users' resources
- Why side effects (emails) must happen after commit, not inside the transaction
