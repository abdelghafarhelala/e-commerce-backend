# Cart and storefront (Nest)

## Location

```
src/storefront/
  storefront.controller.ts        public /store routes
  dto/storefront-product-query.dto.ts
src/cart/
  cart.controller.ts, cart.service.ts, cart.module.ts, cart.constants.ts
  dto/cart-item.dto.ts
  schemas/cart.schema.ts
src/auth/guards/optional-jwt-auth.guard.ts
src/products/pricing.ts            shared price/discount math (products + cart)
```

## Storefront (public, no JWT)

| Method | Path | Returns |
|---|---|---|
| GET | `/store/products` | Published products only (status forced, `?status` stripped), the store's filters (size, color, age, girl/boy, season, price, on sale, in stock, category with its sub-categories: [05-products.md](./05-products.md)). `sort` by date or price. Paging by cursor (see below) |
| GET | `/store/products/suggest?q=` | Search as you type: up to 10 published products whose clean name **starts with** `q`, A to Z; in English or in Arabic; only `id`, `name`, `nameAr`, `slug`, `coverImage`, `minPrice`. Empty `q` → 400 |
| GET | `/store/products/:slug` | One published product by slug; draft/archived/unknown → 404 |
| GET | `/store/filters` | Every size, color, age, girl/boy and season with the number of products beside it, the price range and `total`. Takes the same filters. Without any: the public lists of sizes and colors. See [05-products.md](./05-products.md) |
| GET | `/store/categories/tree` | Category tree |

### Product list paging (Phase 6)

Newest first (`createdAt` desc, then `_id` desc), served by the `{status, category?, createdAt, _id}` indexes.

| Request | Answer |
|---|---|
| `GET /store/products?limit=20` (first page) | `{ data, nextCursor, hasMore }`: no total count |
| `GET /store/products?limit=20&after=<nextCursor>` | the next products after the bookmark |
| `GET /store/products?page=2` (old app versions) | the old `{ data, page, hasData, totalPages }` (counts every match) |
| `page` and `after` together | `400 INVALID_PAGINATION` |
| a broken or edited `after` | `400 INVALID_CURSOR` |

The cursor is base64url JSON of the last product's `createdAt` and `_id` ([`cursor.ts`](../src/common/pagination/cursor.ts)), with a version field so we can change it later. A cursor page asks MongoDB for `limit + 1` products: the extra one only tells us `hasMore`.

Variants: only `isActive: true`; `stock`, `lowStockThreshold`, `isActive` removed, `inStock: boolean` added. Admin `/products` routes are unchanged (JWT + roles).

## Cart routes

Guard: `OptionalJwtAuthGuard` — no `Authorization` header = guest; header present but invalid/expired = **401** (never a silent fallback to a guest cart).

| Method | Path | Body | Notes |
|--------|------|------|-------|
| GET | `/cart` | — | Never writes. No cart yet → empty cart. Unknown/expired `X-Cart-Token` → 404 |
| POST | `/cart/items` | `{ variantId, quantity }` (1–99) | Adds or increases. First guest add returns `cartToken` once |
| PATCH | `/cart/items/:variantId` | `{ quantity }` (0–99, 0 removes) | 404 if the line isn't in the cart |
| DELETE | `/cart/items/:variantId` | — | Idempotent |
| DELETE | `/cart` | — | Empties the cart |
| POST | `/cart/merge` | — | **JWT + `X-Cart-Token` required.** Merges the guest cart into the user's cart. 200 |

All responses return the same cart view:

```json
{
  "items": [{ "variantId": "…", "productId": "…", "name": "…", "nameAr": "…", "slug": "…", "sku": "…",
              "options": { "size": "6-9 months" }, "size": { "key": "6-9m", "name": "…", "nameAr": "…", … },
              "color": null, "image": "…", "quantity": 2,
              "unitPrice": 15050, "priceAtAdd": 14000, "lineTotal": 30100, "status": "ok", "lastOnes": null }],
  "notices": [{ "code": "PRICE_CHANGED", "variantId": "…", "oldPrice": 14000, "newPrice": 15050 }],
  "subtotal": 30100,
  "itemCount": 2,
  "shippingFee": 5000,
  "total": 35100,
  "shippingVaries": false,
  "freeShippingThreshold": 100000,
  "currency": "EGP",
  "expiresAt": "…",
  "cartToken": "only on the add that created a guest cart"
}
```

- Money is integer minor units (piasters). `subtotal`/`itemCount` count only `status: "ok"` lines.
- `nameAr`, `size` and `color` can be `null` (no Arabic name yet, or nothing picked from the lists): show `name` and `options` then.
- Line `status`: `ok` | `insufficient_stock` | `out_of_stock` | `unavailable` (inactive variant, unpublished or deleted product).
- `lastOnes`: how many are left, only when that's 3 or fewer ("last one left"). Otherwise `null`: the exact stock is not public.
- `shippingFee` and `total` come from `computeTotals()`, as in checkout, without a coupon (`POST /cart/coupon/preview` answers with one). Both are 0 when nothing in the cart can be bought.
- `?governorate=giza` on `GET /cart`, `POST /cart/items` and `PATCH /cart/items/:variantId` gives the delivery price of that place. Without it, `shippingFee` is the lowest price we have and `shippingVaries` is `true` when another place costs more: show "from". `freeShippingThreshold` is `null` when delivery is never free.
- Notice codes: `PRICE_CHANGED`, `QUANTITY_EXCEEDS_STOCK` (`requested`, `available`), `OUT_OF_STOCK`, `ITEM_UNAVAILABLE`, `QUANTITY_CAPPED_ON_MERGE` (`requested`, `quantity`), `LINES_DROPPED_ON_MERGE` (`dropped`).

When an add or a change is refused, the answer is **400** with a `code`:

| `code` | `data` | Meaning |
|---|---|---|
| `ITEM_UNAVAILABLE` | | not for sale (any more) |
| `OUT_OF_STOCK` | | none left |
| `NOT_ENOUGH_STOCK` | `{ available }` | fewer left than asked |
| `CART_LINE_LIMIT` | `{ max }` | more than 99 of one item |
| `CART_FULL` | `{ max }` | more than 50 different items |

## Data model (`carts` collection)

| Field | Meaning |
|---|---|
| `user` | ObjectId for a user cart, `null` for a guest cart |
| `guestTokenHash` | SHA-256 of the guest token (`select: false`). The token itself is never stored |
| `items[]` | Embedded `{ variant, quantity, priceAtAdd, addedAt }` |
| `expiresAt` | Sliding expiry, pushed forward on every change: guest 7 days, user 60 days |

Indexes: partial unique `{ user }` (only real users: a plain unique index would allow just one `null` guest cart), partial unique `{ guestTokenHash }`, TTL `{ expiresAt }` (MongoDB **deletes** the cart, roughly within a minute after it expires; the code also treats `expiresAt <= now` as missing), `{ 'items.variant' }`.

**Why embedded:** a cart is small and bounded (≤ 50 lines ≈ 5 KB, far under the 16 MB document limit), always read with its items, and one document means one atomic update and no orphan items when the TTL deletes the cart.

## Rules

- **Client prices are never trusted.** Only `variantId` + `quantity` are accepted; prices come from `products/pricing.ts` on every read.
- **Purchasable** = variant `isActive` and product `status: published`.
- **Stock is checked, not reserved.** Add/update reject quantities above current stock (feedback only, not race-proof). Checkout re-checks and reserves.
- **Limits:** 50 lines per cart, 99 per line (both also enforced atomically in the update filters).
- **Atomic add:** `$inc` on the matching line (`$elemMatch` + positional `$`), otherwise `$push` guarded by `'items.variant': { $ne }` and `'items.49': { $exists: false }`; retried if another request pushed the line in between.
- **User cart creation:** atomic upsert; the partial unique index turns a rare double-create into E11000, which is retried as a read.
- **GET is safe:** reading never updates `priceAtAdd` or removes lines. `priceAtAdd` is refreshed when the line is changed.
- **Read cost:** cart + variants (`$in`) + products (`$in`) = 3 queries for any cart size. The names of sizes and colors come from Redis (one more query every 10 minutes).

### Merge rule (`POST /cart/merge`)

1. Same variant in both carts: quantities summed, capped at the stock (if stock > 0) and at 99 → `QUANTITY_CAPPED_ON_MERGE`.
2. Lines in only one cart are kept: the user's lines first, then the guest's newest lines, up to 50 → `LINES_DROPPED_ON_MERGE`.
3. The guest cart is deleted **in the same transaction**, so a retried merge finds nothing and changes nothing.

## Client contract (Flutter)

- Store `cartToken` from the first guest add; send it as `X-Cart-Token` on every cart request while logged out. On a 404 for the cart, forget the token.
- After login/register: `POST /cart/merge` with the JWT **and** `X-Cart-Token`, then delete the stored token.
- On 401 with a JWT: refresh the access token and retry; don't fall back to a guest cart.
- Show notices by `code`; format prices as `value / 100`.
- Search box: call `/store/products/suggest?q=` while typing (debounce ~300 ms), and `/store/products?search=` for the results page. Search matches whole words; Arabic letter variants and vowel marks don't matter.
- Product list (endless scroll): first request without `after`; then send the `nextCursor` you got as `after`, until `hasMore` is `false`. The cursor is a black box: never build or change it. On `400 INVALID_CURSOR`, start again from the first page.
