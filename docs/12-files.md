# Files and images (Phase 7)

Product, variant and category pictures. The app uploads the file **straight to the object storage** (MinIO locally; S3 or Cloudflare R2 later) with a short-lived signed link. A background job then checks the file and makes 3 WebP sizes, and products, variants and categories point at the result by **upload id**. Guide: [phase-7-files-images.md](./phase-7-files-images.md).

## Where the code is

| Path | What |
|------|------|
| [`src/files/file-storage.ts`](../src/files/file-storage.ts) | The `FileStorage` port: `presignUpload`, `head`, `read(key, maxBytes)`, `write`, `delete(keys)`; `FILE_STORAGE` token; `StoredFileNotFoundError`, `StoredFileTooLargeError` |
| [`src/files/s3-file-storage.ts`](../src/files/s3-file-storage.ts) | Adapter for any S3 API (MinIO, S3, R2). Signs `content-type` and `content-length`; no checksum in the link (`WHEN_REQUIRED`); path-style when an endpoint is set; deletes in batches of 1,000 |
| [`src/files/fake-file-storage.ts`](../src/files/fake-file-storage.ts) | In-memory adapter for tests; `failNext(n)` simulates a storage outage |
| [`src/files/file-storage.contract-spec.ts`](../src/files/file-storage.contract-spec.ts) | One contract, run against both adapters |
| [`src/files/files.module.ts`](../src/files/files.module.ts) | Global; builds the S3 adapter from the `STORAGE_*` settings |
| [`src/uploads/upload-state.ts`](../src/uploads/upload-state.ts) | `UploadStatus`, allowed moves, `UploadPurpose` (`product-image`, `category-image`) |
| [`src/uploads/upload-rules.ts`](../src/uploads/upload-rules.ts) | Allowed types (JPEG, PNG, WebP), link lifetime (300 s), 30 links per minute per admin |
| [`src/uploads/upload-keys.ts`](../src/uploads/upload-keys.ts) | Keys in the bucket: `incoming/<id>` (original) and `images/<id>/{200,600,1200}.webp`. Always built from the id |
| [`src/uploads/uploads.service.ts`](../src/uploads/uploads.service.ts) | Create a link, complete, view; `move()` = atomic status change |
| [`src/uploads/image-processing.ts`](../src/uploads/image-processing.ts) | `processImage(buffer)` with sharp: real format, pixel limit, rotation, 3 WebP sizes (EXIF removed) |
| [`src/uploads/image.processor.ts`](../src/uploads/image.processor.ts) | The `images` queue job (`concurrency: 2`) |
| [`src/uploads/image-attachments.service.ts`](../src/uploads/image-attachments.service.ts) | Claims uploads for a product / variant / category (in the caller's transaction) and frees the old ones |
| [`src/uploads/image-set.ts`](../src/uploads/image-set.ts) | `ImageSetItem` and `lineImage()` (the small picture of a cart / order line) |
| [`src/uploads/image-links.ts`](../src/uploads/image-links.ts) | Refuses old image links on write (`400 USE_IMAGE_IDS`) |
| [`src/uploads/upload-cleanup.service.ts`](../src/uploads/upload-cleanup.service.ts) | Nightly cleanup: expire, mark, sweep, forget |
| [`src/uploads/admin-uploads.controller.ts`](../src/uploads/admin-uploads.controller.ts) | `/admin/uploads` endpoints |
| [`src/database/seed-images.ts`](../src/database/seed-images.ts) | The seed's sample pictures, made through `processImage` and the port |
| [`docker/minio/start.sh`](../docker/minio/start.sh) | MinIO's start script: buckets, the public-read rule on `images/`, the `incoming/` lifecycle rule |

## Settings

| Key | Default | Role |
|-----|---------|------|
| `STORAGE_ENDPOINT` | `http://localhost:9000` | S3 API address. Empty = real AWS S3 |
| `STORAGE_REGION` | `us-east-1` | Region (R2: `auto`) |
| `STORAGE_BUCKET` | `ecommerce` | Bucket. Tests force `ecommerce-test`, and a helper refuses any bucket not ending in `-test` |
| `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` | `minioadmin` | Keys; **required** in production |
| `STORAGE_PUBLIC_URL` | `http://localhost:9000/ecommerce` | Base of public image URLs (a CDN or custom domain later) |
| `UPLOAD_MAX_BYTES` | `10485760` (10 MB) | Largest file accepted |

Locally: MinIO API on http://localhost:9000, console on http://localhost:9001 (`minioadmin` / `minioadmin`). After a change to `docker/minio/start.sh`, run `docker restart ecommerce-minio`.

**CORS (uploads from a browser):** the browser asks the storage first, "may a page of this site PUT here?". Locally only `http://localhost:5173` (the dashboard) may: `MINIO_API_CORS_ALLOW_ORIGIN` in `docker-compose.yml`. On R2 it's a rule on the bucket: [17-staging-free.md](./17-staging-free.md), part 3, step 6. Phones and scripts are not browsers, so they never need it. In the browser, send only the `Content-Type` header: it writes `Content-Length` by itself and forbids pages to.

## The flow

```
Admin app                    API                          Storage (MinIO / S3)        Worker
   │ POST /admin/uploads ───▶ checks type, size, rate
   │                          creates upload (pending)
   │ ◀── { id, uploadUrl, headers }
   │ PUT uploadUrl (file) ─────────────────────────────▶ incoming/<id>
   │ POST /admin/uploads/:id/complete ─▶ HEAD incoming/<id> (there? right size?)
   │                          adds job upload_<id>, status processing
   │ ◀── 202 { status: processing }                                          reads ≤ max bytes
   │                                                                          sharp: check, rotate, 3 WebP
   │                                                     images/<id>/*.webp ◀ writes
   │                                                                          status ready
   │                                                     incoming/<id> ✕   ◀ deletes original
   │ GET /admin/uploads/:id ──▶ { status: ready, images }
   │ POST /products { imageIds: [id] } ─▶ claims the upload in the same transaction
```

### Upload states

```
pending ──▶ processing ──▶ ready
   │              └──────▶ rejected
   └──▶ expired   (never completed within 1 day)
```

Every move is one `findOneAndUpdate` whose filter includes the allowed "from" states, so two requests can never both move it.

### The image job

1. `pending` → throws (retried later: `complete` adds the job just before it moves the status). Not `processing` → does nothing (already done).
2. Reads the original, at most `UPLOAD_MAX_BYTES` (a Range request).
3. Rejects (`rejectedReason`): `file too large`, `file missing`, `not an image`, `image type not allowed: <format>` (SVG, HEIC, GIF, TIFF…), `too many pixels` (over 40 million, checked from the header before decoding), `broken image: …`.
4. Rotates by the EXIF orientation, then writes 200 / 600 / 1200 px wide WebP (quality 80, never enlarged, **EXIF and GPS removed**) with `Cache-Control: public, max-age=31536000, immutable`.
5. Status `ready` (with `width`, `height`, `sizes`), **then** deletes the original. A crash at any point is safe to run again.

### Who can read what (bucket rules)

| Key | Without a signature |
|-----|---------------------|
| `images/<id>/<size>.webp` | **readable by anyone** who knows the name (read only, no listing) |
| `incoming/…` | `403`; deleted by the storage after 1 day (lifecycle rule) |
| anything else, listing, writing | `403` |

In production: S3 takes the same JSON policy. R2 has no bucket policies (a bucket is public through a custom domain), so `images/` and `incoming/` would need two buckets.

## Collection `uploads`

`{ purpose, uploadedBy, declaredType, declaredSize, status, sizes: { small, medium, large } | null, width, height, attachedTo: { kind: product | variant | category, id } | null, rejectedReason, orphanedAt, createdAt, updatedAt }`

Indexes: `{ status, createdAt }`, `{ orphanedAt }`, `{ attachedTo.kind, attachedTo.id }`.

**One image, one owner:** `attachedTo` is set when a product, variant or category takes the image, and cleared when it lets it go. Another owner gets `409 IMAGE_IN_USE`.

## Images on other documents

| Document | Written from | Read-only copies |
|----------|--------------|------------------|
| Product | `imageIds` (max 10; the first is the cover) | `coverImage` (medium of the first), `images` (mediums of the rest), `imageSet[]` |
| Variant | `imageIds` | `images` (every medium), `imageSet[]` |
| Category | `imageId` (`null` removes it) | `image` (medium), `imageSet` (object or `null`) |
| Cart line | the variant's first image, else the product's first photo of the variant's color, else its cover (else an old link) | `image` = **small** size |
| Order item | same as the cart, at checkout | `image` (small), `imageId` (so the cleanup keeps it) |

`imageSet` item: `{ small, medium, large, width, height }` (URLs, 200 / 600 / 1200 px wide). On a **product** also `colorKey`.

**Photos of a color** (website, Step 1): `imageColors: [{ imageId, colorKey }]` on a product says "this photo shows the pink one". The website shows a shopper who picked pink the photos with `colorKey: "pink"` and those with `null` (every color). Sending `imageColors` replaces the whole list; leaving it out keeps the color of every photo that stays; a photo that leaves the product takes its color with it.

On create and update, the upload ids are checked and claimed **in the same transaction** as the save: if anything fails, nothing is saved and nothing is claimed. On update, `imageIds` **replaces** the list (`[]` removes every image; leaving it out changes nothing). Deleting a product / variant / category frees its images.

New indexes for the cleanup: `{ imageIds: 1 }` on products and variants, `{ imageId: 1 }` on categories, `{ 'items.imageId': 1 }` on orders.

**Old links:** `coverImage` / `images` / `image` sent on a write → `400 USE_IMAGE_IDS` with `{ fields: [...] }` (also `variants.<i>.images` inside `POST /products`). Old links already in the database still read fine (no `imageSet`).

## Cleanup (nightly `clean-uploads`, 04:00 shop time)

1. **Expire:** `pending` for more than 1 day → `expired`.
2. **Mark:** `ready`, free, more than 1 day old → checked against products, variants, categories **and orders** → unused → `orphanedAt = now`.
3. **Sweep:** marked 7+ days ago → checked **again** → document deleted (atomic "delete if still free"), then its files.
4. **Forget:** `rejected` / `expired` documents older than 7 days.

An image only an old order shows is kept forever (`keptByOrder`). One the catalog shows while its upload says "free" is kept and logged as a warning (`keptInUse`: a write path forgot to claim it). Batches of 500; safe to run twice.

## Endpoints (admins only: `JwtAuthGuard` + `Roles(Admin)`)

| Method | Path | Notes |
|--------|------|-------|
| POST | `/admin/uploads` | `{ purpose, contentType, size }` → `201 { id, uploadUrl, method: 'PUT', headers: { Content-Type, Content-Length }, expiresAt }` (5 minutes). `400 UPLOAD_TYPE_NOT_ALLOWED`, `400 UPLOAD_TOO_LARGE`, `429 TOO_MANY_REQUESTS` (30 per minute) |
| POST | `/admin/uploads/:id/complete` | `202 { id, status }` (+ `rejectedReason`). Safe to call again: answers the current status. `409 UPLOAD_NOT_FOUND` (file not there, or wrong size), `409 UPLOAD_EXPIRED`, `503 STORAGE_UNAVAILABLE`, `404` (unknown, or another admin's upload) |
| GET | `/admin/uploads/:id` | `{ id, purpose, status, width, height, rejectedReason, images: { small, medium, large } \| null, createdAt }`; `404` as above |
| POST | `/admin/uploads/cleanup` | Runs the cleanup now. **Dry run** unless `{ "dryRun": false }`. → `200 { dryRun, expired, marked, unmarked, deleted, keptInUse, keptByOrder, forgotten }` |

`PUT uploadUrl` goes to the **storage**, not the API: `200` when stored; `403` when the headers differ from the signed ones or the link expired.

## Error codes

| Code | Status | When |
|------|--------|------|
| `UPLOAD_TYPE_NOT_ALLOWED` | 400 | `contentType` isn't `image/jpeg`, `image/png` or `image/webp` |
| `UPLOAD_TOO_LARGE` | 400 | `size` over `UPLOAD_MAX_BYTES` |
| `TOO_MANY_REQUESTS` | 429 | more than 30 links a minute |
| `UPLOAD_NOT_FOUND` | 409 | `complete` before the file arrived (or a different size) |
| `UPLOAD_EXPIRED` | 409 | `complete` on an expired upload |
| `STORAGE_UNAVAILABLE` | 503 | the storage didn't answer; try again |
| `IMAGE_NOT_READY` | 400 | an id that isn't a `ready` upload; `details.imageIds` |
| `IMAGE_WRONG_PURPOSE` | 400 | a `category-image` on a product (or the reverse); `details.imageIds` |
| `IMAGE_IN_USE` | 409 | the image belongs to something else; `details.imageIds` |
| `USE_IMAGE_IDS` | 400 | an image link was sent; `details.fields` |
| `IMAGE_NOT_ON_PRODUCT` | 400 | `imageColors` names a photo that is not in the product's `imageIds`; `details.imageIds` |
| `UNKNOWN_COLOR` | 400 | `imageColors` names a color that is not in the list; `details.colorKey` |

## Tests

Real MinIO, bucket `ecommerce-test`: `test/file-storage`, `uploads-model`, `uploads`, `uploads-complete`, `image-job`, `product-images`, `photo-colors`, `image-serving`, `upload-cleanup`, `old-image-links`, `seed-images` (`.e2e-spec.ts`), plus unit tests for the state machine, `processImage` and the fake storage. Test pictures (EXIF with GPS, sideways, a pixel bomb, an SVG, a fake JPEG) are in [`test/fixtures/`](../test/fixtures), made by `make-fixtures.mjs`.

## Flutter contract

**Admin app, one picture:**

1. `POST /admin/uploads { purpose: 'product-image', contentType: 'image/jpeg', size: <bytes> }`.
2. `PUT uploadUrl` with **exactly** the returned `headers` and the file bytes as the body. No `Authorization` header (the link is the permission).
3. `POST /admin/uploads/:id/complete` → `202`.
4. `GET /admin/uploads/:id` every second (stop after about 10 s) until `ready` (show `images.small`) or `rejected` (show `rejectedReason`).
5. Save the product with `imageIds: [id, ...]` (the order = the gallery order; the first is the cover).

- Several pictures can go through steps 1–4 at the same time.
- Step 2 failed or took over 5 minutes → start again at step 1 (a new link).
- `UPLOAD_TYPE_NOT_ALLOWED` / `rejected: not an image`: convert to JPEG on the phone first (iPhone HEIC photos).
- `IMAGE_IN_USE`: upload the picture again for this product.
- Never send `coverImage`, `images` or `image` (`400 USE_IMAGE_IDS`).

**Shopper app (read only):** use `imageSet` when it isn't empty (`small` in lists and the cart, `medium` on the product page, `large` for zoom); otherwise fall back to `coverImage` / `images` (old products). Image URLs never change (a new picture = a new id), so the app can cache them forever.
