# Data modeling (Phase 9)

Coupons, reviews, the wishlist, deleting users and categories, the migration runner, and how a stored field is reshaped without downtime. Guide, with the reasons and the real numbers: [phase-9-data-modeling.md](./phase-9-data-modeling.md).

## Where the code is

| Path | What |
|------|------|
| [`src/database/migration-runner.ts`](../src/database/migration-runner.ts) | The runner: remembers what ran (`migrations` collection), runs the rest in order, one run at a time (a lock that expires after 30 minutes) |
| [`src/database/migrate.ts`](../src/database/migrate.ts) | The command: `npm run migrate`, `npm run migrate:status`, `migrate:<name>` |
| [`src/database/migrations/`](../src/database/migrations) | One file per migration, listed in [`index.ts`](../src/database/migrations/index.ts). The table is in [`CLAUDE.md`](../CLAUDE.md) |
| [`src/coupons/`](../src/coupons) | Coupons, redemptions, the preview, the admin endpoints |
| [`src/orders/totals.ts`](../src/orders/totals.ts) | Subtotal → minus coupon → plus shipping = total (one place, used by preview and checkout) |
| [`src/reviews/`](../src/reviews) | Reviews, the copied rating, admin hide, the nightly `repair-ratings` |
| [`src/wishlist/`](../src/wishlist) | Wishlist items |
| [`src/users/users.service.ts`](../src/users/users.service.ts) | `deleteAccount`: soft delete + anonymize, in one transaction |
| [`src/products/discount.ts`](../src/products/discount.ts) | The only code that knows how a discount is stored |

## Coupons

A coupon is `{ code, type: 'percent' | 'fixed', value, minSubtotal, maxDiscount, maxUses, usedCount, perUserLimit: 1 | null, startsAt, endsAt, isActive }`. Codes are stored in upper case and are unique.

- **Discount:** percent = `floor(subtotal × value / 100)`, never above `maxDiscount`; never more than the subtotal.
- **Shipping** is decided on the subtotal **after** the coupon.
- **"Once per customer"** is counted by account, and by mobile number for somebody without one.
- **The last uses:** one conditional update (`usedCount < maxUses`, with `$expr`) inside the checkout transaction. 200 parallel checkouts on a coupon with `maxUses: 100` gave exactly 100 orders and 100 × `409 COUPON_USED_UP`.
- **Once per customer:** a row in `coupon_redemptions` per use, with a partial unique index on `{ coupon, user }` (only for `oncePerUser: true` rows).
- **The order keeps a snapshot:** `coupon: { coupon, code, type, value, discount }` and `couponDiscount`. Changing the coupon later never changes old orders.
- **Cancel** gives the use back. A refund does not. A card payment that arrives after its order expired takes the use again, even if that goes one above `maxUses` (the shopper paid: we keep the order).

## Reviews

- Only a shopper with a **delivered** order containing the product can review it. One review per product per shopper (unique index).
- Shown at once. An admin can hide and unhide (audit-logged).
- The product keeps `ratingSum` and `ratingCount`, changed with `$inc` in the same transaction as the review. The API shows `ratingAverage` (1 decimal, `null` with no reviews) and `ratingCount`.
- Every night at 03:45 `repair-ratings` recounts the visible reviews and fixes any product whose copy is wrong.

## Wishlist

- One row per `{ user, product }` (unique index). Adding twice or removing something that isn't there both answer `200`: the end state is what counts ("idempotent").
- At most 200 items (`409 WISHLIST_FULL`).
- The list is 2 queries, whatever its length: the rows, then all their products with one `$in`.

## Deleting

**Users** are never removed: orders, reviews and the audit log point to them. Deleting a user, in one transaction:

1. keeps the row, with `deletedAt`, email `deleted-<id>@deleted.invalid`, name `Deleted user`, no phone, no password;
2. removes their sessions, addresses, children, cart, wishlist and pending email links;
3. shows their reviews as "Deleted user" (`authorName: null` for shoppers), and removes the child's height from them.

Then every token they hold stops working. Login, refresh, forgot-password and the admin user list all skip deleted users. The old email can sign up again. The admin order view shows `customer: { name: 'Deleted user', email: null, deleted: true }` for a deleted user, and for orders of users removed before Phase 9.

**Categories** with products (archived ones too) or subcategories can't be deleted: `409 CATEGORY_IN_USE` with `{ products, subcategories }`.

## Reshaping a stored field: expand → migrate → contract

Products and variants stored `discountType` + `discountValue`; they now store `discount: { type, value }`. Three deploys, so old and new servers can run side by side:

| Deploy | The code | Then run |
|--------|----------|----------|
| 1. Expand | Writes both shapes, reads the new one first, else the old | (nothing) |
| 2. Migrate | Same code | `migrate:fill-discount-object` |
| 3. Contract | Writes and reads only `discount` | `migrate:drop-old-discount-fields` |

The **API did not change**: requests and responses still use `discountType` and `discountValue`. **Orders** keep their own `discountType`/`discountValue`: they are snapshots, never migrated.

### The same idea again: sizes and colors (website, Step 1)

Variants had only a typed text (`options.size: "6-9 months"`). Now they also have `sizeKey` and `colorKey`, which point to a list ([06-attributes.md](./06-attributes.md)).

| Step | What | State |
|------|------|-------|
| 1. Expand | New fields beside the text. Text alone is still accepted. Old code ignores the new fields | Done |
| 2. Fill | `migrate:add-size-and-color-lists`, then `migrate:fill-variant-size-and-color`. A text in no list is counted and shown, never guessed | Done (runs with the deploy) |
| 3. Contract | Refuse a typed size or color | **Later**: when the dashboard's form sends keys and no variant is left without one |

One gap to know: a variant that the **old** version saves in the seconds of the switch, after the fill ran, has no key. Saving it once more fixes it. `db.product_variants.countDocuments({ colorKey: null, 'options.color': { $exists: true } })` finds them; check it before step 3.

## Endpoints

| Route | Who | What |
|-------|-----|------|
| `POST /cart/coupon/preview` | anyone (30 per minute) | `{ code, governorate? }` → `{ code, discount, subtotal, couponDiscount, shippingFee, total, totalAfter }` |
| `POST /checkout`, `POST /checkout/guest` | user, anyone | New optional `couponCode`; `expectedTotal` includes the coupon |
| `POST/GET /admin/coupons`, `GET/PATCH /admin/coupons/:id`, `POST /admin/coupons/:id/deactivate` | admin | Manage coupons (list: cursor, ≤ 100). With `page` the list has numbered pages. Filters: `search` (part of the code), `type`, `state` |
| `GET /admin/coupons/totals`, `/state-counts` | admin | The dashboard's number cards and tabs |
| `POST /products/:productId/reviews` | user | `{ rating 1–5, title?, body?, fit?, heightCm?, variantId? }`. `fit`: `small`, `as_expected` or `big`. `heightCm`: 40 to 160. `variantId`: which one she bought, for the size |
| `PATCH /reviews/:id`, `DELETE /reviews/:id` | the author | Change or remove their review |
| `GET /users/me/reviews` | user | Their reviews (cursor). `?products=id,id`: only of these |
| `GET /store/products/:slug/reviews/summary` | anyone | `{ count, average, stars: { 1…5 }, fit: { small, as_expected, big } }`, visible reviews only |
| `GET /store/products/:slug/reviews` | anyone | Visible reviews, newest first (cursor; `?rating=5` to filter) |
| `GET /admin/reviews`, `/admin/reviews/:id` | admin | Every review, the hidden ones too. Filters: `search` (customer or words), `rating`, `status` (`shown`/`hidden`), `sort` |
| `GET /admin/reviews/totals`, `/status-counts` | admin | The dashboard's number cards and tabs |
| `POST /admin/reviews/:id/hide`, `/unhide` | admin | Hide or show again |
| `GET /users/me/wishlist` | user | Items (cursor). `product`: the same as in the shop's lists, `null` when it isn't for sale any more |
| `GET /users/me/wishlist/ids` | user | Only the product ids, newest first (for the hearts) |
| `PUT /users/me/wishlist/:productId`, `DELETE …` | user | Add, remove |
| `DELETE /users/me` | user | Delete my account: `{ password }` |
| `DELETE /users/:id` | admin | Delete a user (audit-logged) |

## Error codes

| Status | Code | When |
|--------|------|------|
| 400 | `COUPON_INVALID` | Preview or checkout; `data.reason`: `NOT_FOUND`, `INACTIVE`, `NOT_STARTED`, `EXPIRED`, `USED_UP`, `MIN_SUBTOTAL`, `ALREADY_USED` |
| 409 | `COUPON_USED_UP` | Someone took the last use during your checkout |
| 409 | `COUPON_ALREADY_USED` | Same shopper, "once" coupon, two checkouts at the same time |
| 400 | `COUPON_RULES` | Admin: percent above 100, or the end is not after the start |
| 409 | `COUPON_CODE_TAKEN` | Admin: the code exists |
| 400 | `CART_EMPTY` | Preview with an empty cart |
| 403 | `NOT_A_BUYER` | Review without a delivered order of the product |
| 409 | `ALREADY_REVIEWED` | Second review of the same product |
| 409 | `WISHLIST_FULL` | 200 items already |
| 409 | `CATEGORY_IN_USE` | The category has products or subcategories |
| 401 | — | `DELETE /users/me` with a wrong password |

## Flutter contract

- **Coupon:** call preview when the shopper types a code; show `couponDiscount` and `total`. Send `couponCode` and the shown `total` as `expectedTotal` at checkout. On `409 COUPON_USED_UP`, remove the code, preview again, and ask the shopper to confirm the new total.
- **Product page:** `ratingAverage` (may be `null`) and `ratingCount`; reviews from `/store/products/:slug/reviews`, `nextCursor` for more.
- **Write a review:** show the button only on delivered orders; `403 NOT_A_BUYER` and `409 ALREADY_REVIEWED` are normal answers, not crashes.
- **Wishlist heart:** `PUT` to add, `DELETE` to remove; both are safe to repeat (a double tap is fine). Items with `available: false` were unpublished: show them greyed out.
- **Delete my account:** ask for the password, send `DELETE /users/me { password }`, then clear the stored tokens and go to the login screen.
