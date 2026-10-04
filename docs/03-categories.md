# Categories feature (Nest)

## Location

```
src/categories/
  schemas/category.schema.ts
  dto/create-category.dto.ts, update-category.dto.ts, category-query.dto.ts
  categories.controller.ts
  categories.service.ts
  categories.module.ts
```

## Model design (parentId)

One collection for categories and subcategories:

- Root category: `parent: null` (e.g. Electronics)
- Subcategory: `parent: <ObjectId of root>` (e.g. TVs under Electronics)
- Products (future) can store a `categoryId` pointing at either level

### Fields

| Field | Notes |
|-------|--------|
| `name` | required, trim |
| `slug` | required, unique, lowercase; auto from name if omitted on create |
| `description` | optional |
| `image` | optional string URL (no file upload yet; clients send public URL) |
| `parent` | ObjectId ref Category, default null, indexed |
| timestamps | yes |

## Auth

Controller: `@UseGuards(JwtAuthGuard, RolesGuard)`

| Operation | Roles |
|-----------|--------|
| POST, PATCH, DELETE | `@Roles(Role.Admin)` |
| GET list, GET tree, GET by id | any valid JWT (admin or user) |

## Routes

Base: `/categories`

| Method | Path | Notes |
|--------|------|--------|
| POST | `/categories` | admin create |
| GET | `/categories` | query: `page`, `limit`, `parentId`, `all` |
| GET | `/categories/tree` | nested tree (**must stay registered before `:id`**) |
| GET | `/categories/:id` | one category |
| PATCH | `/categories/:id` | admin update |
| DELETE | `/categories/:id` | admin; blocked if children exist |

### List query behavior (`findAll`)

- No `parentId`, `all` false → **roots only** (`parent: null`)
- `parentId=<id>` → children of that parent
- `all=true` → flat list of all categories

Paginated: returns `{ data, page, totalPages }` → interceptor adds `hasData`.

### Tree endpoint (`GET /categories/tree`)

Loads all categories, groups by parent, returns roots with nested `subCategories` arrays (recursive shape). Example `data` item:

```json
{
  "id": "...",
  "name": "Electronics",
  "slug": "electronics",
  "image": "http://…",
  "description": "…",
  "subCategories": [
    {
      "id": "…",
      "name": "TVs",
      "slug": "tvs",
      "image": "http://…",
      "parent": "<electronicsId>",
      "subCategories": []
    }
  ]
}
```

Message: `categories tree retrieved successfully`.

## Service rules

- Create/update with `parent`: parent document must exist
- Update cannot set `parent` to self
- Delete fails with `400` if any category still has this id as `parent`
- Duplicate slug → `409` `Slug already exists`
- Invalid ObjectIds handled as bad request / not found as appropriate

## Create body example

Root:

```json
{
  "name": "Electronics",
  "image": "https://example.com/electronics.jpg",
  "description": "Devices"
}
```

Sub:

```json
{
  "name": "TVs",
  "parent": "<electronicsMongoId>",
  "image": "https://example.com/tvs.jpg"
}
```

## Image note

`image` is a URL string only. Multipart file upload (Multer / S3 / etc.) is not implemented; field name can stay when upload is added later.
