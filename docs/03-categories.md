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
| `name` | required, trim. The English one; the slug is made from it |
| `nameAr` | optional: the name in Arabic. `null` on categories made before it existed: show `name` instead, so no migration is needed |
| `slug` | required, unique, lowercase; auto from name if omitted on create. A taken one gets its parent in front (`girls-shoes`), then a number. A typed one is never changed: taken → `409` |
| `description` / `descriptionAr` | optional, in English / Arabic |
| `imageId` | optional upload id (`ready`, purpose `category-image`); `null` removes it. Phase 7, see [12-files.md](./12-files.md) |
| `image` / `imageSet` | **read-only copies** from `imageId` (medium URL; every size). Sending `image` → `400 USE_IMAGE_IDS` |
| `parent` | ObjectId ref Category, default null, indexed |
| timestamps | yes |

## Auth

Controller: `@UseGuards(JwtAuthGuard, RolesGuard)`

| Operation | Roles |
|-----------|--------|
| POST, PATCH, DELETE | `@Roles(Role.Admin)` |
| GET list, GET tree, GET by id | admin (since Phase 8; shoppers use `/store/categories/tree`) |

## Routes

Base: `/categories`

| Method | Path | Notes |
|--------|------|--------|
| POST | `/categories` | admin create |
| GET | `/categories` | query: `page`, `limit`, `parentId`, `all` |
| GET | `/categories/tree` | nested tree (**must stay registered before `:id`**) |
| GET | `/categories/product-counts` | `{ categoryId: number }`, archived products too; categories without products are left out |
| GET | `/categories/:id` | one category |
| PATCH | `/categories/:id` | admin update; into itself or its own subcategory → `400 CATEGORY_LOOP` |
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
  "imageId": "<uploadId>",
  "description": "Devices"
}
```

Sub:

```json
{
  "name": "TVs",
  "parent": "<electronicsMongoId>",
  "imageId": "<uploadId>"
}
```

## Image note

Upload the picture first (`POST /admin/uploads` with purpose `category-image`), then send its id as `imageId`. Links are refused on write (`400 USE_IMAGE_IDS`). See [12-files.md](./12-files.md).
