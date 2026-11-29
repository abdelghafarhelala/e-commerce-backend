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
| `coverImage` | optional URL — primary image for app list/card |
| `images` | `string[]` gallery URLs |
| `category` | ObjectId ref Category, required; **populated** on GET list/detail/create/update responses (object with `id`, `name`, …) |
| `brand` | optional string |
| `status` | `draft` \| `published` \| `archived` (default `draft`) |
| `discountType` | `amount` \| `percentage` \| null |
| `discountValue` | cents if amount; 1–100 if percentage; null when none |
| timestamps | yes |

## Variant fields

| Field | Notes |
|-------|--------|
| `product` | ObjectId ref Product |
| `sku` | unique, stored uppercase; **optional on create** — auto from product slug + sorted option values if omitted |
| `barcode` | optional |
| `options` | map/object e.g. `{ color, size }`; `{}` for default |
| `price` | int cents, required |
| `compareAtPrice` | optional int cents |
| `stock` | cached qty; never negative; change via inventory adjust |
| `lowStockThreshold` | default `5` |
| `isActive` | default `true` |
| `images` | optional gallery override |
| `discountType` / `discountValue` | optional override; both null → inherit product |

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
| GET list / GET by id | any valid JWT |

## Routes

Base: `/products`

| Method | Path | Notes |
|--------|------|-------|
| POST | `/products` | admin create (+ variants or default SKU) |
| GET | `/products` | filtered list (see below) |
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
| `search` | case-insensitive name/slug |
| `category` | ObjectId |
| `brand` | case-insensitive exact brand |
| `status` | product status |
| `minPrice` / `maxPrice` | cents; ≥1 **active** variant in range (**same** variant for both) |
| `hasDiscount=true` | product-level discount **or** ≥1 active variant discount |
| `inStock=true` | ≥1 active variant with `stock > 0` |

Price filters use list `price`, not `effectivePrice` (index-friendly).

Variant-dependent filters use aggregation `$lookup` on `product_variants`.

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
  "name": "Nike Air Max",
  "category": "<categoryId>",
  "coverImage": "https://cdn.example.com/card.jpg",
  "images": [
    "https://cdn.example.com/1.jpg",
    "https://cdn.example.com/2.jpg"
  ],
  "brand": "Nike",
  "status": "published",
  "discountType": "percentage",
  "discountValue": 10,
  "variants": [
    {
      "sku": "NIKE-AM-RED-42",
      "options": { "color": "Red", "size": "42" },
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

`coverImage` and `images` are URL strings only. Multipart upload is not implemented.

## Consistency guarantees (Phase 1)

- **Stock changes are atomic:** `adjustInventory` uses one conditional `findOneAndUpdate` with `$inc` (stock check in the filter). No read-modify-write, so no overselling under concurrent requests.
- **Multi-document writes are transactions:** `create` (product + variants + initial movements), `addVariant`, `adjustInventory` (stock + movement) and `remove` run in `connection.transaction()`. Every query inside gets `{ session }`.
- **Ledger invariant:** for every variant, `stock` = sum of its inventory movements' `quantity`.
