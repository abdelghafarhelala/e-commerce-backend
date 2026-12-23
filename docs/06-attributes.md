# Attributes feature (Nest)

## Location

```
src/attributes/
  schemas/attribute.schema.ts
  dto/create-attribute.dto.ts, update-attribute.dto.ts, attribute-query.dto.ts
  dto/attribute-value.dto.ts   (one size or one color)
  option-lists.ts              (what a value is, and finding one by its text)
  starter-lists.ts             (the sizes and colors a shop starts with)
  attributes.controller.ts
  attributes.service.ts
  attributes.module.ts
```

## Purpose

Site-wide attribute definitions reused on product variants as option keys
(e.g. `Color`, `Size`).

Two of them hold a **list of values** (website, Step 1): `kind: "size"` and `kind: "color"`. Products pick from these lists. Every other attribute (`Material`) has `kind: null` and no list: its values stay free text on each variant's `options` map.

## Fields

| Field | Notes |
|-------|--------|
| `name` | required, unique, trim |
| `slug` | unique, lowercase; auto from name if omitted |
| `kind` | read-only: `size`, `color` or `null`. At most one attribute of each |
| `values[]` | read-only here; changed with the three `values` routes below. In order, small first |
| timestamps | yes |

One value:

| Field | Size | Color |
|-------|------|-------|
| `key` | `"6-9m"`: what products save. Made from `name` if omitted. **Never changes** | `"light-blue"` |
| `name`, `nameAr` | `"6-9 months"`, `"6-9 شهور"`, both required | `"Light Blue"`, `"لبني"` |
| `order` | whole number; last if omitted | same |
| `ageGroup` | required: `0-3m`, `3-6m`, `6-12m`, `1-3y`, `3-7y` | `null` |
| `minHeightCm`, `maxHeightCm` | the child's height, 30 to 200: both, or none (`null`) | `null` |
| `hex` | `null` | required, `"#BFE3F7"` |

Shoppers read both lists, without a login, from `GET /store/filters` ([05-products.md](./05-products.md)).

The starter sizes have **no heights**: they come from the supplier's size chart, not from us.

## Auth

| Operation | Roles |
|-----------|--------|
| POST, PATCH, DELETE | admin |
| GET list, GET by id | admin (since Phase 8) |

## Routes

Base: `/attributes`

| Method | Path | Notes |
|--------|------|-------|
| POST | `/attributes` | admin create |
| GET | `/attributes` | `page`, `limit` (default 50), `search` |
| GET | `/attributes/usage` | `{ slug: how many sizes use it }` |
| GET | `/attributes/:id` | one attribute |
| PATCH | `/attributes/:id` | admin update |
| DELETE | `/attributes/:id` | admin delete |
| POST | `/attributes/:id/values` | add a size or a color |
| PATCH | `/attributes/:id/values/:key` | change one (not its `key`) |
| DELETE | `/attributes/:id/values/:key` | only if no product uses it |

The three `values` routes answer with the whole attribute.

```http
POST /attributes/<id of Size>/values
{ "key": "6-9m", "name": "6-9 months", "nameAr": "6-9 شهور", "ageGroup": "6-12m", "minHeightCm": 68, "maxHeightCm": 74 }
```

Duplicate name/slug → `409`. Deleting one that sizes use, or changing its slug → `409 ATTRIBUTE_IN_USE` with `data: { sizes }` (the name can change).

| Status | Code | When |
|--------|------|------|
| 400 | `ATTRIBUTE_HAS_NO_LIST` | A value for an attribute with `kind: null` |
| 400 | `ATTRIBUTE_VALUE_INVALID` | A color without `hex`, a size without `ageGroup`, one height without the other, ... The message says which |
| 409 | `ATTRIBUTE_VALUE_EXISTS` | The key, or one of the names, is in the list already; `data: { key }` |
| 409 | `ATTRIBUTE_VALUE_IN_USE` | Deleting a value that products use; `data: { variants, products }` |
| 409 | `ATTRIBUTE_IS_LIST` | Deleting the size or color attribute, or changing its slug (renaming is fine) |
| 404 | — | No value with this key |

## What happens to products when a list changes

- **A new name** shows on every product at once: products keep the key, not the name. Their English text in `options` is updated in the same transaction.
- **A new value** ("XL") is picked at once for variants that already had exactly this typed text and no key. Their products are then found by the size and color filters too.
- **Orders never change.** They keep the names as they were on the day of the order.
- The lists are cached in Redis (10 minutes) and forgotten on every change, together with the cached product pages.
