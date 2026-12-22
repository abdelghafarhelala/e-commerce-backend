# Attributes feature (Nest)

## Location

```
src/attributes/
  schemas/attribute.schema.ts
  dto/create-attribute.dto.ts, update-attribute.dto.ts, attribute-query.dto.ts
  attributes.controller.ts
  attributes.service.ts
  attributes.module.ts
```

## Purpose

Site-wide attribute definitions reused on product variants as option keys
(e.g. `Color`, `Size`). Values stay free-text on each variant’s `options` map.

## Fields

| Field | Notes |
|-------|--------|
| `name` | required, unique, trim |
| `slug` | unique, lowercase; auto from name if omitted |
| timestamps | yes |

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

Duplicate name/slug → `409`. Deleting one that sizes use, or changing its slug → `409 ATTRIBUTE_IN_USE` with `data: { sizes }` (the name can change).
