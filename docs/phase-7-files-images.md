# Phase 7: Files and images

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 6](./phase-6-performance.md) merged.

This guide is written for someone **learning** backend. Every new word is explained the first time it appears, and there is a **word list** right below. If a sentence still doesn't make sense, that's a bug in this guide: ask, and we fix the guide.

---

## Words you will meet (read this first)

| Word | What it means, in plain words |
|---|---|
| **File storage / object storage** | A service made only for keeping files ("objects"): photos, PDFs, videos. You give it a file and a name, it keeps it safe, and gives it back when asked. It is **not** our server's disk. |
| **S3** | Amazon's object storage. Its way of talking (its "API") became a standard: many other services speak "S3" too. |
| **MinIO** | A free object storage that speaks S3 and runs in Docker. We use it on our laptops, so we don't need an Amazon account to learn. |
| **Cloudflare R2** | Another object storage that speaks S3, often cheaper in production. Our code will work with MinIO, S3 or R2 by changing settings only. |
| **Bucket** | A big folder in object storage, like `ecommerce`. |
| **Key** | The full name of a file inside a bucket, like `images/6b21.../600.webp`. It looks like a path, but it's just a name. |
| **Upload** | Sending a file from the phone (or the admin's browser) to a storage. |
| **Pre-signed URL** | A link our server creates and **signs** with its secret key. It means: "whoever has this link may upload **one** file, with **this** name, **this** type and **this** size, in the next **5 minutes**". The phone uploads straight to the storage with it. Our server never touches the file's bytes. Explained in Step 2. |
| **Signature** | A code computed from the request's details and a secret key. If anyone changes a detail (the size, the name...), the signature no longer matches and the storage refuses the request. |
| **Content-Type (MIME type)** | A label saying what a file is: `image/jpeg`, `image/png`, `application/pdf`. The phone **chooses** this label, so it can lie. |
| **Magic bytes** | The first few bytes of a file, which show what it really is. Every JPEG starts with `FF D8 FF`, every PNG with `89 50 4E 47`. Checking them catches a "photo" that is really something else. |
| **Thumbnail** | A small copy of an image (200 px wide, for example), so a list of products doesn't download 20 big photos. |
| **WebP** | A modern image format: the same photo, about 30% smaller than JPEG. Every current phone and browser can show it. |
| **EXIF** | Hidden information inside a photo: the camera model, the date, sometimes the **GPS position** where it was taken. We remove it. |
| **Orphan file** | A file that nobody uses any more: its product was deleted, or the admin uploaded it and then never saved the product. It still costs money to keep. |
| **Lifecycle rule** | A rule we give the storage, like "delete every file under `incoming/` after 1 day". The storage applies it by itself. |
| **CDN** | Servers around the world that keep copies of our public files close to users, so photos load fast everywhere. Phase 11. |
| **Port / adapter** | From Phase 4: our code talks to an **interface** ("the port", here `FileStorage`), and a small class ("the adapter") does the real work for one service (S3/MinIO). Swapping services means swapping the adapter only. |

---

## Why this phase exists

Today our products have images, but **we don't handle any files**. The admin types image **links** (URLs) by hand:

```json
{ "name": "Blue Mug", "coverImage": "https://somewhere.com/mug.jpg", "images": ["https://..."] }
```

Where do those links come from? The admin must upload the photos **somewhere else** first, then copy the links. That's the first problem. Here are all of them:

| Problem | What happens today |
|---|---|
| No upload at all | The admin needs another website to host the photos |
| Any link is accepted | A link can point to a 12 MB photo, to a page that is deleted next week (broken image), or to a server that tracks who looks at it |
| No small copies | A list of 20 products makes the phone download 20 full-size photos. That's slow and costs the shopper mobile data |
| Hidden data in photos | A photo taken on a phone can contain the GPS position of the admin's home |
| Nothing is cleaned up | (Once we store files ourselves) deleted products would leave their photos behind forever |

**The goal of this phase:** the admin picks a photo in the admin app, it's uploaded **straight to the storage**, our server checks it, makes small WebP copies in the background, and attaches it to a product. Files nobody uses are removed automatically.

Same rule as every phase: **write the test first, watch it fail, then make it pass.**

---

## The big picture: three ways to upload a file

**Way 1: through our server.** The phone sends the photo to our API, our API saves it.

```
Phone ──(4 MB photo)──> Our server ──(4 MB again)──> Storage
```

It looks simple, but:
- **Our server waits** for the whole file. On a slow phone network, a 4 MB upload can take a minute. During that minute, one of our server's connections is busy doing nothing useful. 50 admins uploading = 50 busy connections.
- **Memory or disk fills up.** The file passes through our server's memory or its disk. Big files, or many at once, can crash it.
- **Every byte travels twice**, and we pay for both trips.
- With several servers (Phase 11), a file saved on server A's disk doesn't exist on server B.

**Way 2: a pre-signed URL (what we'll build).** Our server only **gives permission**. The file goes straight to the storage.

```
1. Phone ──"I want to upload a 2 MB JPEG"──> Our server
2. Our server ──"OK, here's a link valid 5 minutes, for exactly that file"──> Phone
3. Phone ──(2 MB photo)──> Storage           (our server is not involved)
4. Phone ──"done"──> Our server ──> checks the file, makes the small copies (in the background)
```

Our server only handles small JSON messages. The storage, which is built for big files, does the heavy work.

**Way 3: a third-party upload service** (Cloudinary, Uploadcare...). They do everything, including thumbnails. It's a valid choice for a real business. But it hides exactly what we want to learn, so we do Way 2.

---

## The steps

```
Step 0   MinIO in Docker, settings, and a FileStorage port with an S3 adapter
Step 1   An "uploads" collection: every file we know about, and its state
Step 2   Ask for permission: the pre-signed upload link
Step 3   "Upload finished": check the file really arrived
Step 4   The background job: check what the file really is, make WebP sizes, remove EXIF
Step 5   Attach images to products, variants and categories
Step 6   Serving images: public links that can be cached forever
Step 7   Cleaning up orphan files
Step 8   Old image links (the ones in the database today)
```

---

## Step 0: MinIO, settings, and the storage port

### 0.1 MinIO in docker-compose

We add a `minio` service next to Mongo and Redis:
- port **9000**: the S3 API (what our code talks to);
- port **9001**: a web console, to look inside the buckets with your eyes (like Mailpit for emails).

A small one-time setup container creates two buckets, `ecommerce` (dev) and `ecommerce-test` (tests), and gives them their rules (Step 6 and Step 7).

> **Disk space:** the MinIO image is about 200 MB, and `sharp` (Step 4) about 30 MB. Check that you have room before `docker compose up`.

### 0.2 New settings

All of them get a **default** that works with the local MinIO, so most people need nothing in `.env`:

| Setting | Default | What it is |
|---|---|---|
| `STORAGE_ENDPOINT` | `http://localhost:9000` | Where the S3 API is. For real S3, leave it empty |
| `STORAGE_REGION` | `us-east-1` | S3 needs a region, even MinIO (any value works there) |
| `STORAGE_BUCKET` | `ecommerce` | The bucket |
| `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` | (MinIO's local login) | The storage's username and password. Real values go only in `.env`, never in git |
| `STORAGE_PUBLIC_URL` | `http://localhost:9000/ecommerce` | The start of every public image link (later, the CDN's address) |
| `UPLOAD_MAX_BYTES` | `10485760` (10 MB) | The biggest file we accept |

Like every setting, they're checked when the app starts (`src/config/env.validation.ts`). The tests force the `ecommerce-test` bucket, just like they force the `ecommerce_test` database. A helper refuses any bucket whose name doesn't end in `-test`.

### 0.3 The `FileStorage` port

Same idea as payments in Phase 4. The rest of the app never imports the AWS library directly; it uses our own small interface:

```ts
interface FileStorage {
  /** A link that allows ONE upload of exactly this key, type and size. */
  presignUpload(key: string, contentType: string, size: number, expiresInSeconds: number): Promise<string>;
  /** Size and type of a stored file, or null if it doesn't exist. */
  head(key: string): Promise<{ size: number; contentType: string } | null>;
  read(key: string, maxBytes: number): Promise<Buffer>;
  write(key: string, body: Buffer, contentType: string, cacheControl: string): Promise<void>;
  delete(keys: string[]): Promise<void>;
}
```

One adapter, `S3FileStorage`, uses the official AWS library (`@aws-sdk/client-s3`). It works with MinIO, S3 and R2, because they all speak S3. A fake in-memory adapter is used for unit tests and for the "storage is down" test.

**Tests for this step:** the adapter's real round trip against MinIO (write, head, read, delete). And the guard: a test setup pointing at a bucket without `-test` refuses to start.

---

## Step 1: The `uploads` collection

Every file gets a document **before** it exists in the storage. This is how we know which files are ours, who uploaded them, and whether they are used.

```ts
{
  _id,                         // also used in the key: incoming/<_id>
  purpose: 'product-image',    // or 'category-image'
  uploadedBy: <admin user id>,
  declaredType: 'image/jpeg',  // what the app SAID
  declaredSize: 2_345_678,
  status: 'pending',           // see below
  sizes: { small: 'images/<_id>/200.webp', medium: '...600.webp', large: '...1200.webp' },
  width, height,               // of the original, after checking
  attachedTo: null,            // { kind: 'product', id } once used
  rejectedReason: null,
  orphanedAt: null,            // Step 7
  createdAt, updatedAt,
}
```

Its life, as a **state machine** (like orders in Phase 3: only these moves are allowed):

```
pending ──(app says "done", file is there)──> processing ──(job OK)──> ready
   │                                              │
   └──(never finished, 1 day)──> expired          └──(not a real image / too big)──> rejected
```

- `pending`: we gave a link, the file may or may not be uploaded yet.
- `processing`: the file arrived; the background job is checking it.
- `ready`: checked, small copies made. Only `ready` images can be attached to a product.
- `rejected`: not an image, too big, too many pixels... The reason is saved and shown to the admin.
- `expired`: the app never said "done". Nothing to keep.

**Tests for this step:** unit tests of the allowed moves (e.g. `pending → ready` directly is refused).

---

## Step 2: Asking for permission (the pre-signed link)

```
POST /admin/uploads
{ "purpose": "product-image", "contentType": "image/jpeg", "size": 2345678 }

201 →
{
  "id": "6b21...",
  "uploadUrl": "http://localhost:9000/ecommerce/incoming/6b21...?X-Amz-Signature=...",
  "method": "PUT",
  "headers": { "Content-Type": "image/jpeg", "Content-Length": "2345678" },
  "expiresAt": "2026-12-16T10:05:00Z"
}
```

What the server checks **before** giving the link:
- the user is an admin (shoppers can't upload in this phase);
- `contentType` is in our list: `image/jpeg`, `image/png`, `image/webp`. **Not SVG**: an SVG file can contain JavaScript, which would run in the browser of anyone who opens it;
- `size` is more than 0 and at most `UPLOAD_MAX_BYTES`;
- a limit on how many links one admin can ask for per minute (we have a rate limiter since Phase 5).

**We choose the file's name (the key), never the app.** The key is `incoming/<upload id>`. If the app could choose, someone could send `../../products/other.jpg` or overwrite another file.

**What the signature locks:** the key, the `Content-Type` and the `Content-Length` (the size). If the app sends a bigger file, or another type, the storage itself answers `403` and stores nothing. The link expires after 5 minutes.

> **Why `PUT` and not `POST`?** Amazon S3 also has "POST uploads" with a size **range** (`content-length-range`). But Cloudflare R2 doesn't support them. A signed `PUT` with the exact size works on S3, R2 and MinIO, so our code stays portable. The cost: the app must say the exact size first, which it always knows.

**Tests for this step (all red first):**
- a shopper gets `403`; no token gets `401`;
- `image/svg+xml`, `application/pdf` → `400 UPLOAD_TYPE_NOT_ALLOWED`; 0 bytes or 11 MB → `400 UPLOAD_TOO_LARGE`;
- the link **really works** against MinIO: the test uploads a small JPEG with `fetch` → `200`;
- the link **really refuses** a different file: a bigger body, or another `Content-Type` → `403` from MinIO;
- an `uploads` document exists with `status: pending`.

---

## Step 3: "Upload finished"

```
POST /admin/uploads/:id/complete   →   202 { "id": "...", "status": "processing" }
```

Why not trust the app? Because the app might say "done" when the upload actually failed, or never call this at all. So the server checks the storage itself:
- the upload exists, is `pending`, and belongs to **this** admin (another admin's id → `404`, like the IDOR rule from Phase 3);
- `head(incoming/<id>)` says the file is there, with the declared size. If not → `409 UPLOAD_NOT_FOUND` ("upload the file first");
- then `status: processing`, and a job is added to the queue (Phase 5). The answer is `202 Accepted`: "received, still working on it".

Calling `complete` twice is fine: the second call sees `processing` (or `ready`) and answers the same thing. Same idea as idempotency in Phase 3.

**Tests for this step:** complete before uploading → `409`; another admin's upload → `404`; twice → same answer, **one** job; after complete → status `processing`, one job in the queue.

---

## Step 4: The background job: check and make the sizes

Why in the background? Resizing a big photo takes 100–500 ms of CPU. Doing it inside the request would slow the API for everyone (Phase 5's lesson).

The job (`images` queue, run by the worker) does this:

1. **Read the file** from `incoming/<id>` (at most `UPLOAD_MAX_BYTES`).
2. **Check what it really is.** We open it with **`sharp`** (a fast image library). If sharp can't read it as a JPEG, PNG or WebP, it isn't one, whatever the app said. → `rejected: 'not an image'`. This also checks the magic bytes.
3. **Check the pixels**, not only the bytes. A 1 MB PNG can be 30,000 × 30,000 pixels: opening it needs gigabytes of memory and can crash the worker. This is called a **decompression bomb**. We set sharp's `limitInputPixels` (for example 40 million pixels) → `rejected: 'too many pixels'`.
4. **Turn it the right way.** Phone photos are often stored sideways, with an EXIF note saying "rotate 90°". We apply the rotation, then **remove all EXIF** (GPS, camera, dates).
5. **Make 3 WebP sizes:** `200.webp` (lists, cart), `600.webp` (product page), `1200.webp` (zoom). Never bigger than the original.
6. **Write them** to `images/<id>/...` with `Cache-Control: public, max-age=31536000, immutable` (Step 6).
7. **Delete the original** from `incoming/`. We don't keep it: it may contain EXIF, and nobody needs it.
8. `status: ready`, save `width`, `height`, `sizes`.

**The job must be safe to run twice** (Phase 5: a job can be retried after a crash). Writing the same keys again just replaces them with the same content, and step 8 only moves `processing → ready`. If the original is already gone and the sizes exist, the job just finishes.

**Tests for this step (with real files from `test/fixtures/`):**
- a JPEG → `ready`, three WebP files exist, the biggest is at most 1200 px wide, and the original is gone;
- a text file renamed `.jpg` and declared `image/jpeg` → `rejected`, nothing public was written;
- a tiny-but-huge PNG (the "bomb") → `rejected: too many pixels`, the worker is still alive;
- a photo with GPS EXIF → the WebP files have no EXIF;
- a sideways photo (EXIF "rotate") → the small copy is upright (width < height);
- the job run twice → same result, no error.

---

## Step 5: Attaching images to products, variants and categories

The admin now sends **upload ids**, not links:

```json
POST /products
{ "name": "Blue Mug", "category": "...", "imageIds": ["6b21...", "6b22..."] }   // first = cover
```

The server checks, **in the same transaction** as saving the product:
- each id is a `ready` upload with the right purpose (`product-image` for products) → otherwise `400 IMAGE_NOT_READY` / `IMAGE_WRONG_PURPOSE`;
- it isn't already used by **another** product (one image, one owner: that makes cleanup simple) → otherwise `409 IMAGE_IN_USE`;
- then it marks the uploads `attachedTo: { kind: 'product', id }`, and un-marks the images that were removed (they become orphan candidates, Step 7).

**What the shopper app receives stays compatible.** `coverImage` and `images` are still URL strings (the 600 px version), so old app versions keep working. A new field gives every size:

```json
"coverImage": "http://localhost:9000/ecommerce/images/6b21.../600.webp",
"images": ["..."],
"imageSet": [{ "small": ".../200.webp", "medium": ".../600.webp", "large": ".../1200.webp", "width": 1200, "height": 1600 }]
```

`width` and `height` let the app reserve the right space before the image loads, so the page doesn't "jump".

The same for variants (`imageIds`) and categories (`imageId`). Cart lines and order snapshots (Phase 3) use the **small** size.

**Tests for this step:** create and update with ids; `pending`, `rejected`, wrong-purpose and already-used ids are refused; removing an image from a product frees it; the storefront answer has the URLs and `imageSet`; the cart and a new order show the small URL.

---

## Step 6: Serving images

Product images are **public**: anyone can see a product photo. So the `images/` part of the bucket is readable by anyone, while `incoming/` stays private (unchecked files are never public).

**Each key is used once, forever.** A new photo gets a new upload id, so a new key. A file under a key **never changes**. That's why we can tell phones and CDNs: "keep this for a year, it will never change" (`immutable`). Changing a product's photo = new key = the app downloads the new one. No cache to delete, unlike Phase 6.

Private files (invoices, for example) would use short **pre-signed download** links instead. We don't have any yet.

**Tests for this step:** an image URL from the storefront answer downloads with no token (`200`, `Content-Type: image/webp`, the long `Cache-Control`); an `incoming/` key without a signature → `403`.

---

## Step 7: Cleaning up orphan files

Files cost money every month, so we remove the ones nobody uses. The hard part is being **sure** nobody uses them. Deleting a photo that's still shown is much worse than keeping an extra one.

**Where can orphans come from?**

| Case | How we clean it |
|---|---|
| The app asked for a link but never uploaded, or never said "done" | A **lifecycle rule** on `incoming/`: the storage deletes anything older than 1 day by itself. A nightly job marks those uploads `expired` |
| Uploaded and `ready`, but never attached (the admin closed the page) | Orphan candidate after 1 day |
| Removed from a product, or its product/variant/category was deleted | Orphan candidate from that moment |
| `rejected` | The job already deleted the original; nothing public was written |

**Careful: orders.** Phase 3 copies the image link into each order line, so an old order still shows what was bought. If the product is deleted, its photo is still used **by the order**. So the cleanup must also check orders before deleting anything. We save the upload id in the order line too (`imageId`), with an index, so this check is fast.

**Two steps, like hiding an index before dropping it (Phase 6, Step 9):**
1. **Mark:** each night, the job finds candidates and checks every place that can use an image: products, variants, categories, **orders**. Still unused → `orphanedAt: now`. Used again → `orphanedAt: null`.
2. **Sweep:** an upload that has been an orphan for **7 days** (still checked again, right before) → delete its files, then its document.

The 7 days give a safety margin: a bug in the "is it used?" check shows up in the logs as "would delete X" long before anything is really deleted. The job logs how many files it marked and deleted. A `dryRun` option only logs.

**Tests for this step:** a never-completed upload becomes `expired`; an attached image is never marked; an image used only by an **order** is never deleted; a freshly removed image is marked but **not** deleted; after 7 days (we move the clock in the test) it's deleted from MinIO and from the collection; the job run twice → same result.

---

## Step 8: The old image links

The database already has thousands of image links (the seed uses picsum.photos), and old app versions may still send links. What do we do?

- **Reading:** old links keep working. A product with old links has no `imageSet`; the app shows `coverImage` as before.
- **Writing:** we **stop accepting** new links in `coverImage` / `images` (`400 USE_IMAGE_IDS`). From now on, every image goes through the upload flow, so it's checked and resized. (See "Decisions" below.)
- **The seed:** uploads a few real sample photos once (through the same `FileStorage` port) and reuses them, so dev data looks like production data.

A migration of the old links (download each one, run it through the job) is possible, but not needed for a learning project: the seed data is fake anyway.

---

## The admin and Flutter flow

```
1. POST /admin/uploads { purpose, contentType, size }       → { id, uploadUrl, method, headers }
2. PUT  uploadUrl  (with exactly those headers, the file as the body)   → 200 from the storage
3. POST /admin/uploads/:id/complete                         → 202 { status: 'processing' }
4. GET  /admin/uploads/:id  (every second, max ~10 s)        → { status: 'ready', sizes } or { status: 'rejected', reason }
5. POST /products { ..., imageIds: [id, ...] }
```

- Steps 1–4 can run for several photos at the same time.
- If step 2 fails (network), ask for a **new** link (step 1) and try again; an old link may have expired.
- The shopper app only **reads**: use `imageSet` when it exists (`small` in lists, `medium` on the product page, `large` for zoom), otherwise `coverImage`.

**Error codes:** `UPLOAD_TYPE_NOT_ALLOWED`, `UPLOAD_TOO_LARGE`, `UPLOAD_NOT_FOUND` (complete before the file arrived), `IMAGE_NOT_READY`, `IMAGE_WRONG_PURPOSE`, `IMAGE_IN_USE`, `USE_IMAGE_IDS`.

---

## When something goes wrong

| What you see | Why it happens | What to do |
|---|---|---|
| The upload gets `403 SignatureDoesNotMatch` | The app sent different headers (type, size) than the ones we signed, or the clock is wrong | Send exactly the `headers` from step 1 |
| The upload gets `403 Request has expired` | More than 5 minutes passed | Ask for a new link |
| A CORS error in the admin's **browser** | The browser uploads to another address (the storage), and the storage must allow our admin site | Add the admin site's address to the bucket's CORS rules |
| `complete` answers `409 UPLOAD_NOT_FOUND` | The upload didn't finish, or `complete` was called too early | Wait for the `200` of the upload first |
| Status stays `processing` | The worker isn't running, or the job keeps failing | `npm run start:worker`; check the queue dashboard (Phase 5) |
| `rejected: not an image` | The file isn't really a JPEG/PNG/WebP (maybe HEIC from an iPhone) | Ask the app to convert to JPEG before uploading |
| A photo appears sideways | The rotation note (EXIF) wasn't applied before removing it | Rotate first, then remove EXIF (Step 4) |
| An old order lost its photo | The cleanup didn't check orders | Step 7's order check; the 7-day delay is the safety net |
| Disk full on our server | Files passing through the server | That's why we don't (pre-signed links) |

---

## Security, briefly (Phase 8 goes deeper)

- Never trust the file **name**, the **type** or the **size** the app says. The signature enforces type and size; sharp checks what the file really is.
- No SVG, no HTML: they can run scripts in a browser.
- Unchecked files (`incoming/`) are never public.
- Pixel limit: one small file must not be able to crash the worker.
- Remove EXIF: photos can reveal where someone lives.
- The storage's keys stay in `.env`, and the app only gets pre-signed links that expire in minutes.

---

## Decisions for you (before we start)

1. **Old image links on write:** refuse them (`400 USE_IMAGE_IDS`, recommended: every image is then checked and resized), or keep accepting them next to `imageIds`?
2. **Maximum file size:** 10 MB (recommended: enough for any phone photo; we resize anyway)?
3. **Formats:** JPEG, PNG, WebP (recommended). Add HEIC (iPhone)? It needs extra libraries; the app can convert to JPEG instead.
4. **Who can upload:** admins only in this phase (recommended). Shopper uploads (profile photos, review photos) can reuse the same flow later.

---

## Done checklist

- [x] MinIO in docker-compose (API + console), dev and test buckets created; settings validated with defaults; tests forced to the `-test` bucket
- [x] `FileStorage` port with an S3 adapter (works with MinIO, S3, R2) and an in-memory fake
- [x] `uploads` collection and its state machine (`pending → processing → ready | rejected`, `expired`)
- [x] `POST /admin/uploads`: allowed types, max size, rate limit, our own key; signed `PUT` that MinIO really enforces (tested)
- [x] `POST /admin/uploads/:id/complete`: checks the file is there, owner only, safe to call twice
- [x] Background job: real type check with sharp, pixel limit, rotation, EXIF removed, 3 WebP sizes, original deleted, safe to run twice
- [x] Products, variants and categories take `imageIds`; checked in the same transaction; responses keep `coverImage`/`images` and add `imageSet`
- [x] Public `images/`, private `incoming/`; long `Cache-Control` on images
- [x] Cleanup: lifecycle rule on `incoming/`; nightly mark (checks products, variants, categories **and orders**) and sweep after 7 days; dry run
- [x] Seed uses real uploaded sample images (drawn locally, through the real upload pipeline)
- [x] `docs/12-files.md` written; Flutter flow shared (its "Flutter contract" section)
- [ ] PR merged into `master`

---

## After this phase, you should be able to explain (in your own words)

- Why uploading through our own server is a bad idea, and how a pre-signed link fixes it
- What a signature protects, and why the server (not the app) chooses the file name
- Why we check the file's **content**, not its name or its declared type
- What a decompression bomb is, and how a pixel limit stops it
- Why EXIF is removed, and why the rotation must be applied first
- Why images are resized in a background job, and why that job must be safe to run twice
- Why a file that never changes can be cached forever
- How to clean up orphan files without ever deleting one that is still used (orders!)

---

## What actually happened

This section is filled in **while** we build the phase: what we did, the real numbers from our own computer, and the surprises.

**The computer:** Apple M1, 8 GB RAM, Node 26, Docker (OrbStack).

### Step 0: MinIO, settings, and the storage port

**What we built:**
- A `minio` service in `docker-compose.yml`: S3 API on port 9000, web console on http://localhost:9001 (login `minioadmin` / `minioadmin`, local only). A small script, [`docker/minio/start.sh`](../docker/minio/start.sh), starts MinIO and then creates the two buckets, `ecommerce` and `ecommerce-test`. Docker calls MinIO "healthy" only once the test bucket exists, so `npm run db:up` waits for the buckets too.
- 7 new settings in `src/config/env.validation.ts` (`STORAGE_*`, `UPLOAD_MAX_BYTES`), all with defaults for the local MinIO. **In production the two keys have no default**: the app refuses to start without them, so `minioadmin` can never reach a real server by mistake.
- The port [`src/files/file-storage.ts`](../src/files/file-storage.ts) (`head`, `read`, `write`, `delete`), the S3 adapter [`s3-file-storage.ts`](../src/files/s3-file-storage.ts), and an in-memory fake [`fake-file-storage.ts`](../src/files/fake-file-storage.ts) that can pretend the storage is down (`failNext`). `presignUpload` comes in Step 2, with its own tests.
- `read(key, maxBytes)` asks the storage for **at most `maxBytes + 1` bytes** (an HTTP "Range"). If it gets more than `maxBytes`, the file is too big, and we never downloaded the rest. This protects the worker in Step 4.
- The tests force the `ecommerce-test` bucket (`test/setup-env.ts`), and `createTestApp` refuses any bucket that doesn't end in `-test` (`test/utils/storage.ts`).

**One set of tests for two adapters (a "contract").** The 7 storage tests live in one file, `src/files/file-storage.contract-spec.ts`. The fake runs them in the unit tests, and the S3 adapter runs them against the real MinIO in the e2e tests. Because both pass the **same** tests, we can trust the fake when later tests use it instead of MinIO.

**Numbers:**

| | |
|---|---|
| New tests | 12 unit (4 settings, 7 contract on the fake, 1 "storage down"), 10 e2e (7 contract on MinIO, 3 setup and guard) |
| Full suites | 78 unit, 273 e2e, all passing |
| Broken on purpose | "Not found" handling removed from the adapter: 3 tests went red (missing file, delete, empty file). Put back: green |
| Disk | MinIO image 287 MB, AWS library 19 MB (`@aws-sdk` + `@smithy`). Free disk: 9.9 GB → 9.5 GB |

**Surprises:**

1. **MinIO no longer publishes its free Docker images.** `docker pull minio/minio` and `minio/mc` were refused ("access denied"), on Docker Hub and on quay.io. MinIO stopped publishing them in late 2025. We use **`chainguard/minio:latest-dev`**: Chainguard (a company that rebuilds open-source software) builds the same open-source MinIO code. The `-dev` version includes a shell and the `mc` tool, so one image does everything. Our app doesn't care: it only speaks S3.
2. **A one-time setup container broke `npm run db:up`.** The plan was a second container that creates the buckets and then stops. But `docker compose up --wait` treats a stopped container as a failure (exit code 1), even when it stopped successfully. So the bucket setup moved **into** the MinIO container's start script, and the healthcheck waits for the test bucket.
3. **Reading an empty file with a "Range" fails.** S3 answers `416 InvalidRange` when you ask for "bytes 0 to N" of a 0-byte file. The adapter turns that into an empty result, and the contract has a test for it.

### Step 1: the `uploads` collection

**What we built:**
- The schema [`src/uploads/schemas/upload.schema.ts`](../src/uploads/schemas/upload.schema.ts), with the fields from this guide. A new upload starts `pending`, with every "later" field empty (`sizes`, `width`, `height`, `attachedTo`, `rejectedReason`, `orphanedAt` are `null`). An unknown `purpose` or `status` is refused by the database layer.
- The state machine [`src/uploads/upload-state.ts`](../src/uploads/upload-state.ts), as a table, like payments in Phase 4. `ready`, `rejected` and `expired` are final: nothing moves out of them.
- [`src/uploads/upload-keys.ts`](../src/uploads/upload-keys.ts): the only place that chooses file names (`incoming/<id>`, `images/<id>/200|600|1200.webp`).
- `UploadsService.move(id, to, fields)`: **one** database update whose filter holds the allowed "from" statuses. So the database itself refuses a wrong move, and if 5 processes try the same move at the same moment, exactly 1 wins. It returns `null` when the move isn't allowed.

**Numbers:**

| | |
|---|---|
| New tests | 11 unit (8 state machine, 3 keys), 7 e2e (the collection on the real MongoDB) |
| Full suites | 89 unit, 280 e2e, all passing |
| Broken on purpose | The status filter removed from `move()`: 3 tests went red ("pending → ready is refused", "only one wins", "a final status never moves"). Put back: green |

**Surprises:**

1. **A TypeScript number `enum` has twice as many values as you think.** We first wrote the widths as `enum ImageSize { Small = 200, ... }`. Our test `Object.values(ImageSize)` expected `[200, 600, 1200]`, but got 6 values: `['Small', 'Medium', 'Large', 200, 600, 1200]`. A number enum also stores the way back, from the value to the name. Text enums (like `UploadStatus`) don't do this. We use a plain object (`IMAGE_WIDTHS`) instead.
2. **The state machine test alone isn't enough.** `canMoveUpload()` says which moves are allowed, but code could still write `status: 'ready'` directly. That's why every move goes through `move()`, and the e2e tests check that the **database** refuses wrong moves, not only the table.

### Step 2: asking for permission (the pre-signed link)

**What we built:**
- `POST /admin/uploads` ([`admin-uploads.controller.ts`](../src/uploads/admin-uploads.controller.ts)), admins only. It checks the type and the size, counts the request (**30 links per admin per minute**, then `429 TOO_MANY_REQUESTS`), saves a `pending` upload, and answers with `{ id, uploadUrl, method: 'PUT', headers, expiresAt }`.
- `presignUpload()` on the port, in the S3 adapter (with `@aws-sdk/s3-request-presigner`) and in the fake. The link is valid 5 minutes and is signed for the key, the `Content-Type` and the `Content-Length`.
- The rules live in one file, [`upload-rules.ts`](../src/uploads/upload-rules.ts): allowed types, link lifetime, rate limit.
- Two small differences from the plan above: a size of **0** gets a plain `400` validation error (calling an empty file `UPLOAD_TOO_LARGE` would confuse the app), and a `key` sent by the app is **ignored** (our validation removes unknown fields), not refused. The test checks that the link still uses `incoming/<id>`.

**Numbers:**

| | |
|---|---|
| New tests | 23 e2e on the real MinIO (who may ask, the checks, the answer, the link itself, rate limit), 1 more contract test |
| What MinIO really refused | a bigger file, a smaller file, another `Content-Type`, another file name, an expired link: all `403`, and nothing was stored |
| Full suites | 90 unit, 304 e2e, all passing |

**Broken on purpose, twice:**

1. **Without `signableHeaders`**, only one test went red: "another `Content-Type` → 403". We printed the signed links to see why. The AWS library signs `content-length` **by default**, but not `content-type`. So without that option, the size is still locked, but anyone could upload an SVG with a link made for a JPEG.
2. **Without `requestChecksumCalculation: 'WHEN_REQUIRED'`**, the link gets an extra `x-amz-checksum-crc32` parameter: the checksum of an **empty** body, because we sign before the file exists. Amazon S3 checks it and would refuse every real upload. **MinIO ignores it, so all 23 tests stayed green.** Lesson: our local copy of S3 is not exactly S3. This setting is kept on purpose, with a comment saying why, because no test can protect it here.

**Surprises:**

1. **MinIO is not S3.** See point 2 above. A test that passes on MinIO proves our logic, not every detail of Amazon's service. Phase 11 (deployment) should try one real upload on the real storage.
2. **Node's `fetch` doesn't accept a `Buffer` as a body in TypeScript**, though it works when the code runs. We pass `new Uint8Array(buffer)`. The test ran green before `tsc` complained: ts-jest doesn't stop on type errors here, so we always run `tsc --noEmit` too.

### Step 3: "upload finished"

**What we built:**
- `POST /admin/uploads/:id/complete` → `202 { id, status: 'processing' }`. It finds the upload **of this admin only** (anyone else gets `404 Upload not found`), asks the storage `head(incoming/<id>)`, and checks the size is the declared one. If the file isn't there: `409 UPLOAD_NOT_FOUND`, and the upload stays `pending`.
- A new queue, `images`. `complete` adds one job `{ uploadId }` to it. Nothing runs the job yet: that's Step 4.
- Safe to call again: an upload that is already `processing`, `ready` or `rejected` just answers its status (with `rejectedReason` when rejected). An `expired` one answers `409 UPLOAD_EXPIRED`: ask for a new link.
- If the storage doesn't answer: `503 STORAGE_UNAVAILABLE`, the upload stays `pending`, and the app can simply try again. (The fake storage from Step 0 made this test easy: `failNext(1)`.)
- `GET /admin/uploads/:id`: the app polls it. It shows `status`, `width`, `height`, `rejectedReason`, and `images` (the three public links, once ready). Not in the plan for this step, but the Flutter flow needs it, and Step 4's tests use it.

**The order matters: the job first, then the status.** Each upload's job has a fixed id, `upload_<id>`, and BullMQ never keeps two jobs with the same id. So:
- 5 calls at the same moment → 5 tries to add the job → still **1** job. Then 5 tries to move `pending → processing` → only 1 wins (Step 1's `move()`), and the 4 others read the new status and give the same answer.
- If the server crashes **between** the two, the upload is still `pending`, so the app's retry works. The job will wait for `processing` (Step 4).

**Numbers:**

| | |
|---|---|
| New tests | 12 e2e (11 with the real MinIO, 1 with the fake storage "down") |
| Full suites | 90 unit, 316 e2e, all passing |
| Broken on purpose | The fixed job id removed: "5 calls at the same moment" made **5 jobs** instead of 1. Put back: green |

**Surprises:**

1. **Checking the status first is not enough.** Without the fixed job id, the code still says "if not pending, stop". Called one after the other, that works. Called 5 times **at the same moment**, all 5 read `pending` before any of them changes it, and all 5 add a job. Same lesson as the stock race in Phase 3: a check and a write must be **one** atomic step (here, BullMQ's job id).
2. **An old test knew the list of queues.** The queue dashboard test (Phase 5) expected exactly `emails, events, maintenance`. With `images`, it failed once. That's a good failure: the test exists so that a new queue is a conscious change.

### Step 4: the background job

**What we built:**
- [`src/uploads/image-processing.ts`](../src/uploads/image-processing.ts): `processImage(bytes)`, pure (bytes in, bytes out, no storage, no database), so it has fast unit tests. It:
  1. reads the file's header with **sharp** (`sharp` 0.35, 19 MB). Can't read it → `not an image`;
  2. checks the **real** format is `jpeg`, `png` or `webp` → otherwise `image type not allowed: <format>`;
  3. checks width × height from the header against **40 million pixels** → `too many pixels`, before decoding anything. sharp's own `limitInputPixels` stays as a second guard;
  4. turns the photo upright (`rotate()` reads the EXIF orientation), then writes three WebP files (quality 80) **without** metadata, so EXIF and GPS are gone. `withoutEnlargement`: never bigger than the original.
- [`src/uploads/image.processor.ts`](../src/uploads/image.processor.ts): the job on the `images` queue (2 at a time). It reads `incoming/<id>` (at most 10 MB), calls `processImage`, writes `images/<id>/200|600|1200.webp` with `Cache-Control: public, max-age=31536000, immutable`, moves the upload to `ready`, then deletes the original. A rejected file: the original is deleted, nothing public is written, and the reason is saved.
- Test images in [`test/fixtures/`](../test/fixtures) (about 250 KB), made by `make-fixtures.mjs`: a photo, a small PNG, a WebP, a photo with GPS, a sideways photo, the "bomb", a text file named `.jpg`, an SVG with a `<script>`.

**One change from the plan: the original is deleted LAST.** The plan said "delete the original, then mark ready". We do it the other way: **write the sizes → mark `ready` → delete the original.** Why: if the worker crashes after deleting but before `ready`, the retry finds no original and can't know the width and height any more. In our order, every crash point is safe:
- crash before `ready` → the retry writes the same 3 files again (same content) and marks `ready`;
- crash after `ready` → the retry sees `ready` and stops. The forgotten original in `incoming/` is deleted by the lifecycle rule (Step 7).

**Numbers (Apple M1):**

| | |
|---|---|
| 1600 × 1200 JPEG → 3 WebP sizes | 45 ms (WebP files: 1, 3 and 6 KB; the JPEG was 20 KB) |
| 4000 × 3000 phone-size JPEG (6.6 MB) → 3 sizes | 178 ms |
| The bomb (8,000 × 8,000 PNG, 202 KB file), refused from its header | under 500 ms in the test, nothing decoded |
| The same bomb decoded **without** a limit | 49 ms and **+192 MB** of memory. A 30,000 × 30,000 one would need about 2.7 GB |
| New tests | 8 unit (`processImage`), 10 e2e (the whole flow with the real worker and MinIO, and "safe to run twice") |
| Full suites | 98 unit, 326 e2e, all passing (e2e: 131 s) |

**Broken on purpose, three times (each time exactly one test went red):**
1. Without `rotate()`: the sideways photo stayed sideways.
2. Without the format check: **the SVG was accepted and turned into a WebP.** See surprise 1.
3. Without our pixel check: sharp's own limit still refused the bomb, but with the reason `broken image: Input image exceeds pixel limit`. So the second guard works, and the admin would see a confusing reason.

**Surprises:**

1. **sharp can read much more than JPEG, PNG and WebP.** Its build includes readers for SVG (`rsvg`), HEIC (`heif`), GIF, TIFF and more. "sharp opened it" does **not** mean "it's one of our 3 formats". We check `metadata().format` ourselves. Every extra reader is extra code that could have a security bug, so we don't want untrusted files to reach them.
2. **A one-color 64-megapixel PNG is only 202 KB.** PNG compression is very good at "the same pixel again". That's exactly why we count pixels, not bytes.
3. **The `0 KB` small images.** In our first measurement, a 4000 × 3000 image of random noise gave a 200 px WebP of almost 0 KB: shrinking random noise averages it to flat grey. Real photos have real detail. Test images are not real photos: numbers from them are only rough.

### Step 5: attaching images to products, variants and categories

**What we built:**
- Products and variants take `imageIds` (up to 10, no duplicates), categories take `imageId` (`null` removes it). Sent on update, the list **replaces** the old one; `[]` removes every image; not sent, nothing changes.
- [`src/uploads/image-attachments.service.ts`](../src/uploads/image-attachments.service.ts): `replace(kind, ownerId, ids, session)` and `freeAll(kind, ownerIds, session)`. Always called **inside** the transaction that saves the product, variant or category. So if the save fails, the claim is undone, and if the claim fails (`400 IMAGE_NOT_READY`, `400 IMAGE_WRONG_PURPOSE`, `409 IMAGE_IN_USE`, each with the guilty `imageIds` in `data`), nothing is saved.
- New fields: `imageIds` (the source of truth) and `imageSet` (every size + width/height) on products and variants; `imageId` and `imageSet` on categories. The old fields keep their meaning, so **old app versions see the same thing as before**:
  - product `coverImage` = the first image (600 px), `images` = the **other** images (600 px). `imageSet[0]` is the cover;
  - variant `images` = all its images (600 px);
  - category `image` = its image (600 px).
- Removed images, deleted drafts, deleted variants and deleted categories **free** their images (`attachedTo: null`): orphan candidates for Step 7. An archived product keeps them (it still exists, and old orders link to it).
- Cart lines and new order lines use the **small** picture: the variant's first image, else the product's cover, else the old URL ([`lineImage()`](../src/uploads/image-set.ts)). Order lines also save `imageId`, so Step 7 can check orders.

**A choice: we store the links, not only the ids.** `coverImage`, `images` and `imageSet` are **copies** made at save time. Every read (lists, the cached product page, search suggestions, the cart) already reads these fields, so none of them needs an extra query. Copies usually go stale, but these can't: an image's key never changes (Step 6). Only the start of the link can change, when we put a CDN in front (Phase 11). Then one migration rewrites the start of every link.

**Numbers:**

| | |
|---|---|
| New tests | 20 e2e: products (11), variants (1, the whole life), categories (2), storefront, cart and orders, and an old product with typed URLs (3) |
| Full suites | 98 unit, 346 e2e, all passing. No old test needed a change |

**Broken on purpose (the "one image, one owner" rule), three ways:**

| What we removed | Result |
|---|---|
| The read check ("is it attached elsewhere?") | all 20 green: the claim's filter still refuses |
| The claim count check (`matchedCount`) | all 20 green: the read check still refuses |
| Both | 4 red: "another product's image", "two at the same moment", "a failed update changes nothing", variants |

**Surprises:**

1. **Two guards, each one enough.** We expected "two products at the same moment" to need the claim count check. It didn't: both requests read "free" and both try to write the same upload. MongoDB sees two transactions writing the same document (a **write conflict**), stops one, and Mongoose's `connection.transaction()` runs it **again from the start**. The second time, the read check sees the new owner and answers `409`. We keep both guards: the read check gives clear errors, and the claim filter is the real lock even without a transaction.
2. **Nothing else broke.** The cart, checkout and storefront tests from earlier phases all passed unchanged, including the "how many database questions does checkout ask" test. That's the reward for keeping the old fields and computing `lineImage()` from data already loaded.

### Step 6: serving images

**What we built:** no new app code. The rules live **in the bucket**, because the phone downloads images straight from the storage, never through our API. [`docker/minio/start.sh`](../docker/minio/start.sh) gives each bucket one rule (a "bucket policy"): **anyone may read a file under `images/` if they know its name.** Everything else stays private:

| What a stranger (no token, no signature) tries | Answer |
|---|---|
| Download `images/<id>/600.webp` | `200`, `image/webp`, `Cache-Control: public, max-age=31536000, immutable` |
| Download `incoming/<id>` (unchecked file) | `403` |
| Download any other key | `403` |
| List the files in the bucket (even only `images/`) | `403` |
| Upload to `images/` | `403` |

The long cache header was already set by the job in Step 4; this step proves it reaches the phone.

**Numbers:** 5 new e2e tests (the first one runs the whole real flow: upload → job → attach → storefront → download with plain `fetch`). Full suites: 98 unit, 351 e2e, all passing.

**Broken on purpose:** we replaced our rule with MinIO's ready-made `mc anonymous set download`. The listing test went red: a stranger could list **63 image names** in the test bucket. Our own rule put back (one `docker restart`): green.

**Surprises:**

1. **"download" also means "list".** MinIO's ready-made `download` rule allows `GetObject` **and** `ListBucket` on the folder. Listing lets anyone collect every image name, including the images of **draft** products that aren't for sale yet. Our rule (written as JSON in `start.sh`) allows `GetObject` only. Each image name contains a random upload id, so nobody can guess one.
2. **"Healthy" too early.** In Step 0, the healthcheck said "healthy" as soon as the test bucket existed. The rule is set **after** that, so a test could start in the moment between. Now the script's last line writes a marker file (`/tmp/minio-ready`), and the healthcheck waits for that file.
3. **Changing `start.sh` needs a restart.** MinIO only runs the script when the container starts. After pulling this step: `docker restart ecommerce-minio` (or `npm run db:up`, which recreates it because its healthcheck changed).
4. **The test bucket grows.** Tests write real images to `ecommerce-test` and nothing deletes them (63 files after a few runs, a few KB each). Harmless, and Step 7's cleanup is the real answer for the dev bucket. If it ever matters: `docker exec ecommerce-minio mc rm --recursive --force local/ecommerce-test/images/`.

**In production (Phase 11):** Amazon S3 takes the same JSON policy (and "Block Public Access" must allow it). Cloudflare R2 has no bucket policies: you connect a custom domain to the bucket (public), so there `images/` and `incoming/` would need two buckets. Our code only needs `STORAGE_PUBLIC_URL` to point at the right place.

### Step 7: cleaning up orphan files

**What we built:**
- **A lifecycle rule** on both buckets ([`docker/minio/start.sh`](../docker/minio/start.sh)): MinIO itself deletes anything under `incoming/` older than 1 day. `mc ilm rule import` **replaces** the rules, so a restart doesn't add a second copy.
- [`src/uploads/upload-cleanup.service.ts`](../src/uploads/upload-cleanup.service.ts), run every night at 04:00 shop time (schedule `clean-uploads`). In order:
  1. **expire:** `pending` for more than 1 day → `expired`;
  2. **mark:** `ready`, free (`attachedTo: null`), more than 1 day old → check every place → still unused → `orphanedAt: now`;
  3. **sweep:** marked 7+ days ago → check **again** → delete the **document** first (one atomic "delete if still free"), then its files;
  4. **forget:** `rejected` / `expired` documents older than 7 days (they have no public files).
- "Every place" = products (`imageIds`), variants (`imageIds`), categories (`imageId`) and **orders** (`items.imageId`), each asked with an index, 500 uploads at a time.
- An image only an **old order** still shows is kept forever (`keptByOrder`). An image the catalog shows while its upload says "free" is kept **and logged as a warning** (`keptInUse`): it means some write path forgot to claim it.
- `POST /admin/uploads/cleanup` (admins): runs it now, as a **dry run** unless `{ "dryRun": false }` is sent. It answers the counts: `expired, marked, unmarked, deleted, keptInUse, keptByOrder, forgotten`.
- New indexes: `{ imageIds: 1 }` on products and variants (added to the pinned list in `test/query-plans.e2e-spec.ts`), `{ imageId: 1 }` on categories, `{ 'items.imageId': 1 }` on orders; on uploads `{ status, createdAt }`, `{ orphanedAt }` and `{ attachedTo.kind, attachedTo.id }` (every product save frees its old images by owner).

**Why the document is deleted before the files:** once the document is gone, nobody can attach that id any more (`400 IMAGE_NOT_READY`). If the server crashes between the two, 3 small files stay in the bucket with no document: wasted bytes. The other order could, in a rare race, delete the files of an image someone just attached: a broken picture. Wasted bytes are the safe mistake.

**Numbers:**

| | |
|---|---|
| New tests | 15 e2e (expire, lifecycle rule, mark, sweep with real MinIO files, re-attached, **order only**, "free but still listed", forget, run twice, dry run, the nightly job, the admin endpoint) |
| Full suites | 98 unit, 366 e2e, all passing |
| `{ imageIds: 1 }` on the 100,000-product dev database | built in 0.5 s, **356 KB** (the `slug` index is 6.9 MB) |
| "Does any product use these images?" | with the index: 0 products read, 0 ms. Without it: 100,000 products read, 59 ms, for **every** batch of 500 uploads |
| Broken on purpose | the orders check removed: "an image only an ORDER still shows" went red. Put back: green |

**Surprises:**

1. **A bug only the real storage could catch.** The first sweep sent the files' keys from `gone.sizes`. `gone` is a full Mongoose document, so `Object.values(gone.sizes)` gave Mongoose's internal objects, not the 3 key strings. The AWS library refused to build the request. The in-memory fake would have happily "deleted" nothing. Now the keys are always built from the id (`imageKeys(id)`), never read from stored data.
2. **`createdAt` can't be changed with Mongoose.** To make an upload "2 days old" in a test, `updateOne({ createdAt })` did nothing, silently: with `timestamps: true`, Mongoose protects `createdAt`. The test writes it on the collection directly (`Model.collection.updateOne`).
3. **An old order is a user too.** Without the orders check, all other tests still pass: the product doesn't show the image any more, so it looks unused. Only the "order only" test proves we don't delete what an old order still shows.

### Step 8: the old image links

**What we built:**
- **Writing a link is refused.** `coverImage` / `images` on products, `images` on variants (also inside `POST /products { variants: [...] }`) and `image` on categories now answer `400 USE_IMAGE_IDS`, with the fields that were sent: `{ "fields": ["variants.0.images"] }`. Any value counts, even `[]`: the field itself is the old way. Nothing is saved. ([`src/uploads/image-links.ts`](../src/uploads/image-links.ts))
- **Reading is unchanged.** Old links already in the database still show (the Step 5 test "an old product with typed URLs still works" keeps passing).
- **The seed makes its pictures through the upload path.** [`src/database/seed-images.ts`](../src/database/seed-images.ts) draws 12 product pictures and 8 category pictures (a gradient, a circle and a number), then runs them through **the image job's own code** (`processImage`: 3 WebP sizes, EXIF removed) and writes them with the `FileStorage` port. Products get `imageIds`, `imageSet` and `coverImage` exactly as `POST /products` would write them; each parent category gets its own picture.

**Numbers:**

| | |
|---|---|
| New tests | 10 e2e for the refusal, 4 e2e for the seed pictures (they download, they differ, same ids on a second run) |
| Full suites | 98 unit, 380 e2e, all passing |
| Seed with 300 products (into a scratch database and the test bucket) | 4.7 s in all, 20 pictures, one cover = **2.5 KB** WebP |
| Same data as before? | all 633 variants equal to the dev database seeded before this step; products equal too (except `brand`, see below) |
| Broken on purpose | `@Allow()` removed from `coverImage`: the 2 `coverImage` tests went red (`201`, not `400`). Put back: green |

**Surprises:**

1. **A field you delete is silently ignored.** Our `ValidationPipe` uses `whitelist`: fields that aren't in the DTO are removed **without an error**. If we had just deleted `coverImage` from the DTO, an old app would send a link, get `201`, and think its picture was saved. So the fields stay in the DTOs with `@Allow()` (keep, don't check), and the services refuse them. The on-purpose break proves this.
2. **The order of random calls is part of the data.** The seed used `faker.image.urlPicsumPhotos()` for each cover. Removing that call shifts every random value after it, so every product would change (and Phase 6 measured this exact data). The call stays, its result unused, at the same place.
3. **Brand names are NOT the same on two runs** (older issue, not from this step). The brand list is made when the file loads, before `faker.seed(42)`. Prices, names, stock and statuses are identical; only the brand names change.
4. **Drawn, not photographed.** The sample pictures are drawn locally instead of downloaded: the seed works offline, everyone gets the same files, and nothing from the internet goes through sharp. They are real JPEG files going through the real pipeline, just not photos.
5. **One image, one owner, but 1,000 products share 12 pictures.** Each picture's `attachedTo` is the **first** product that uses it. The others list it in `imageIds`, so the cleanup (Step 7) never deletes it. On dev data, an admin who re-uses a seed picture on another product gets `409 IMAGE_IN_USE`: upload a new one instead.

**To try it:** `npm run seed` (it wipes and refills the dev database, as before; the pictures go to the `ecommerce` bucket).

### Docs

- [`docs/12-files.md`](./12-files.md): the reference (where the code is, settings, flow, states, bucket rules, endpoints, error codes, cleanup, Flutter contract).
- Updated: [`README.md`](./README.md) (index), [`00-overview.md`](./00-overview.md) (MinIO in docker-compose, `STORAGE_*` settings, `FilesModule` / `UploadsModule` in the module map), [`03-categories.md`](./03-categories.md) and [`05-products.md`](./05-products.md) (they still said "send a URL"; now `imageId` / `imageIds`), [`10-jobs.md`](./10-jobs.md) (the `images` queue and the `clean-uploads` schedule).
- No migration: the new indexes are created by the app on start, and old image links stay as they are.

