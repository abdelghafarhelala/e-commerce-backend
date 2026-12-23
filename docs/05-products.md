# Products feature (Nest)

## Location

```
src/products/
  schemas/ product.schema.ts
           product-variant.schema.ts
           inventory-movement.schema.ts
  enums/   product-status.enum.ts
           discount-type.enum.ts
           inventory-movement-type.enum.ts
  dto/     create-product.dto.ts, update-product.dto.ts
           product-query.dto.ts
           create-variant.dto.ts, update-variant.dto.ts
           adjust-inventory.dto.ts
           inventory-movements-query.dto.ts
  products.controller.ts
  products.service.ts
  products.module.ts
```

## Design

Three collections (single implicit warehouse):

1. **products** — catalog shell (name, category, cover, gallery, status, default discount)
2. **product_variants** — sellable SKUs (price in cents, stock, optional discount override)
3. **inventory_movements** — append-only stock ledger

Every product always has **≥1** variant. Creating a product with no `variants` array auto-creates a default SKU (`options: {}`, SKU from slug, `price`/`stock` from body).

Money is always **integer cents** (e.g. `19999` = $199.99).

- Enforced in **two layers**: DTOs (`@IsInt()`) and the **schema** (`integerMinorUnits` validator on `price`, `compareAtPrice`, `discountValue`), so seed scripts and direct DB writes can't store decimals either.
- **Rounding rule:** a percentage discount is `floor(price * value / 100)`, so the customer pays any leftover fraction of a minor unit. Clients format for display only (`15050` → `150.50`).

## Product fields

| Field | Notes |
|-------|--------|
| `name`, `slug` | required; slug unique, lowercase; auto from name if omitted |
| `description` | optional |
| `nameAr`, `descriptionAr` | optional Arabic twins (website, Step 1). `null` removes them. Empty: show the English one |
| `gender` | optional: `girl` \| `boy` \| `both`; `null` = not said |
| `season` | optional: `summer` \| `winter` \| `all_year`; `null` = not said |
| `imageColors` | optional `[{ imageId, colorKey }]`: photos that show one color. A photo that is not in it shows every color. See [12-files.md](./12-files.md) |
| `imageIds` | upload ids (`ready`, purpose `product-image`), max 10, in order; the first is the cover. Phase 7, see [12-files.md](./12-files.md) |
| `coverImage` / `images` / `imageSet` | **read-only copies** written from `imageIds` (medium URL of the first; mediums of the rest; every size). Sending `coverImage` or `images` → `400 USE_IMAGE_IDS` |
| `category` | ObjectId ref Category, required; **populated** on GET list/detail/create/update responses (object with `id`, `name`, …) |
| `brand` | optional string |
| `status` | `draft` \| `published` \| `archived` (default `draft`) |
| `discountType` | `amount` \| `percentage` \| null |
| `discountValue` | cents if amount; 1–100 if percentage; null when none |
| `searchText` | **read-only**: the words of both names in one clean form for search (`normalizeSearchText`), set on create and rename |
| `searchTextAr` | **read-only**: the Arabic name alone, in the same form, or null; for suggestions |
| `brandKey` | **read-only**: the brand in the same clean form (`brandKeyOf`), or null; set on create and when `brand` changes. The brand filter matches it |
| `minPrice`, `maxPrice` | **read-only summary** (Phase 6): cheapest / most expensive **active** variant **after discount**; null when no active variant |
| `inStock` | **read-only summary**: ≥1 active variant with `stock > 0` |
| `hasDiscount` | **read-only summary**: product discount, or ≥1 active variant with its own discount |
| timestamps | yes |

### The variant summary (Phase 6, Step 5)

`minPrice`, `maxPrice`, `inStock` and `hasDiscount` are **copies** of the variants, so list filters read products only (no `$lookup`).

- Computed by **one** function, `computeProductSummary` ([product-summary.ts](../src/products/product-summary.ts)), and saved only by `ProductSummaryService.refresh(productId, session)`.
- Every write that can change them calls `refresh` **in the same transaction**: product create / update, archive, variant add / edit / delete, inventory adjust, checkout, cancel (also the payment-deadline release), late-payment re-reservation.
- Stock writes call it only when a variant **crosses 0** (`afterStockChange`), so normal checkouts stay cheap.
- A nightly job (`check-product-summaries`, 03:30 shop time) recomputes all of them, logs each wrong one (`summary was wrong: stored …, expected …`) and fixes it. A log line means a write path forgot `refresh`.
- `npm run migrate:product-summary` fills them for existing data (idempotent). The seed fills them with the same function.

## Variant fields

| Field | Notes |
|-------|--------|
| `product` | ObjectId ref Product |
| `sku` | unique, stored uppercase; **optional on create** — auto from product slug + sorted option values if omitted |
| `barcode` | optional |
| `sizeKey`, `colorKey` | optional: the key of a value in the lists of sizes and colors ([06-attributes.md](./06-attributes.md)). `null` = none |
| `size`, `color` | **read-only**, in responses: the picked value itself (both names, order, height or hex), or `null` |
| `options` | map/object e.g. `{ color, size }`; `{}` for default. Every option as English text; see below |
| `price` | int cents, required |
| `compareAtPrice` | optional int cents |
| `stock` | cached qty; never negative; change via inventory adjust |
| `lowStockThreshold` | default `5` |
| `isActive` | default `true` |
| `imageIds` | optional upload ids (variant's own pictures); `images` / `imageSet` are read-only copies. Sending `images` → `400 USE_IMAGE_IDS` |
| `discountType` / `discountValue` | optional override; both null → inherit product |

### Size and color: picked, not typed (website, Step 1)

A typed text can be "Blue", "blue" or "blu". A **key** (`"blue"`) points to one value in a list, so it is always the same color, in both languages. Until the dashboard's form sends keys, both ways work ([variant-options.ts](../src/products/variant-options.ts)):

| You send | What is saved |
|---|---|
| `sizeKey: "6-9m"` | The key, and its English name in `options.size` (the emails, the SKU maker and today's dashboard read `options`) |
| A key that is in no list | Nothing: `400 UNKNOWN_SIZE` with `data: { sizeKey }`, or `400 UNKNOWN_COLOR` with `data: { colorKey }` |
| Only `options: { size: "6-9 months" }` | The text. It is exactly a listed key or name (English or Arabic, any case): that value is picked too |
| Only `options: { size: "XL" }`, not in the list | The text as typed, `sizeKey: null`. Never guessed |
| A key **and** a text | The key wins |
| `sizeKey: null` | No size. The text goes too if it came from the list; a text somebody typed stays |

On update, `options` replaces the **whole** map: send every option back, or leave `options` out.

## Inventory movements

| Field | Notes |
|-------|--------|
| `variant` | ObjectId |
| `type` | `purchase` \| `adjustment` \| `sale` \| `return` \| `reservation` \| `release` |
| `quantity` | signed (`+10` / `-2`) |
| `balanceAfter` | stock after apply |
| `reason` | optional |
| `refType` / `refId` | reserved for orders later |
| `createdBy` | admin user from JWT |
| timestamps | yes |

Initial stock on create (`stock > 0`) writes a `purchase` movement. Later stock changes must use the adjust endpoint (not PATCH variant `stock`). Stock update flow: validate → write movement → set `variant.stock`.

## Discount inheritance + effective price

```
source = variant.discountType != null ? variant : product
if amount:     effectivePrice = max(0, price - value)
if percentage: effectivePrice = max(0, price - floor(price * value / 100))
else:          effectivePrice = price
```

Product/variant responses include computed `effectivePrice` and `effectiveDiscount` per variant.

Rules:

- `discountType` and `discountValue` must both be set or both null
- Percentage: `1..100`
- Amount on a variant cannot exceed that variant’s `price`

## Auth

Controller: `@UseGuards(JwtAuthGuard, RolesGuard)`

| Operation | Roles |
|-----------|--------|
| POST / PATCH / DELETE product & variants | `@Roles(Role.Admin)` |
| Inventory adjust + list movements | admin |
| GET list / GET by id | admin (since Phase 8: it shows drafts; shoppers use `/store/products`) |

## Routes

Base: `/products`

| Method | Path | Notes |
|--------|------|-------|
| POST | `/products` | admin create (+ variants or default SKU) |
| GET | `/products` | filtered list (see below) |
| GET | `/products/totals` | admin; **before** `:id`. The numbers above the dashboard's list: `{ total, inStock, lowStock, inventoryValue, highestPrice }`. Archived products and switched-off sizes are not counted; `inventoryValue` is stock × **full** price; `highestPrice` is the highest "from" price, where the dashboard's price slider ends |
| POST | `/products/variants/:variantId/inventory/adjust` | admin; **before** `:id` |
| GET | `/products/variants/:variantId/inventory/movements` | admin ledger |
| GET | `/products/:id` | product + variants + effective prices |
| PATCH | `/products/:id` | admin update product |
| DELETE | `/products/:id` | archive (or hard-delete draft with no movements) |
| POST | `/products/:id/variants` | admin add variant |
| PATCH | `/products/:id/variants/:variantId` | admin update variant |
| DELETE | `/products/:id/variants/:variantId` | blocked if last variant |

### Delete behavior

- Draft product with **no** inventory movements → hard-delete product + variants
- Otherwise → set `status: archived` and deactivate all variants

### GET `/products` query filters

All optional and combinable:

| Param | Behavior |
|-------|----------|
| `page`, `limit` | pagination (defaults 1, 10) |
| `search` | **whole words** in the English or the Arabic name, **all** of them (text index on `searchText`, Phase 6). Ignores case, Arabic alef forms (أ إ آ → ا), ى/ي, ة/ه and vowel marks. On `/store/products`: no partial words (`mu` ≠ `mug`), no English plurals (`mugs` ≠ `mug`). On this admin list the **beginning** of each word is enough (`mu` finds `mug`), because the dashboard searches while typing |
| `category` | ObjectId |
| `brand` | the **whole** brand, exact (on `brandKey`, Phase 6). Ignores case, spaces around it, Arabic alef forms and vowel marks. No partial brands (`acm` ≠ `ACME`) |
| `status` | product status |
| `minPrice` / `maxPrice` | cents; the product's **"from" price** (summary `minPrice`: cheapest active variant **after discount**) is in the range |
| `hasDiscount=true` | summary `hasDiscount` |
| `inStock=true` | summary `inStock` |
| `sort` | `newest` (default), `oldest`, `price_asc`, `price_desc` (the "from" price), `stock_asc`, `stock_desc` (all active sizes together). A product with nothing for sale is last. **Not on `/store/products`** |
| `stock` | `in` (a size can be bought), `low` (in stock, but ≥1 active size is at or under its `lowStockThreshold`), `out` (every active size is at 0). **Not on `/store/products`** |

`sort` by price or stock, `stock` and the totals add the stock up **when asked** ([admin-product-list.ts](../src/products/admin-product-list.ts)): about half a second with 100,000 products. We don't keep a copy on the product, because every sale would then have to update it.

Since Phase 6 these filters read the summary fields on the product, not the variants. **Behavior change** (a business decision): before, a product matched if *any* active variant's *list* price was in the range; now it matches on the price the shopper sees on the product card. `inStock` and the price are now independent (the cheapest variant may be the sold-out one).

Example:

```http
GET /products?search=nike&category=<id>&brand=Nike&minPrice=10000&maxPrice=25000&hasDiscount=true&inStock=true&page=1&limit=10
```

### Adjust inventory body

```json
{
  "quantity": 5,
  "type": "adjustment",
  "reason": "Shelf recount"
}
```

`quantity` is signed and required; `type` defaults to `adjustment`. Rejects zero quantity and negative resulting stock.

## Create body example

```json
{
  "name": "Cotton Pajamas",
  "nameAr": "بيجامة قطن",
  "description": "Soft cotton",
  "descriptionAr": "قطن ناعم",
  "gender": "girl",
  "season": "winter",
  "category": "<categoryId>",
  "imageIds": ["<uploadId1>", "<uploadId2>"],
  "imageColors": [{ "imageId": "<uploadId2>", "colorKey": "pink" }],
  "brand": "Soghanan",
  "status": "published",
  "discountType": "percentage",
  "discountValue": 10,
  "variants": [
    {
      "sku": "PAJAMAS-PINK-6-9M",
      "sizeKey": "6-9m",
      "colorKey": "pink",
      "price": 19999,
      "stock": 20,
      "discountType": "amount",
      "discountValue": 1500
    }
  ]
}
```

Default SKU (no variants array):

```json
{
  "name": "Simple Mug",
  "category": "<categoryId>",
  "price": 2500,
  "stock": 100
}
```

## Images note

Images are uploaded first (`POST /admin/uploads`, pre-signed link straight to the storage), then attached by id with `imageIds`. Links are refused on write (`400 USE_IMAGE_IDS`); old links already stored still read fine. See [12-files.md](./12-files.md).

## Consistency guarantees (Phase 1)

- **Stock changes are atomic:** `adjustInventory` uses one conditional `findOneAndUpdate` with `$inc` (stock check in the filter). No read-modify-write, so no overselling under concurrent requests.
- **Multi-document writes are transactions:** `create` (product + variants + initial movements), `addVariant`, `adjustInventory` (stock + movement) and `remove` run in `connection.transaction()`. Every query inside gets `{ session }`.
- **Ledger invariant:** for every variant, `stock` = sum of its inventory movements' `quantity`.
