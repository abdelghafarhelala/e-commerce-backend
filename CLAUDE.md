# Project notes

## Database migrations

Migrations live in [`src/database/migrations/`](src/database/migrations), listed in [`index.ts`](src/database/migrations/index.ts). Since Phase 9 a runner remembers which ones a database already has (the `migrations` collection), so you don't have to:

```bash
npm run migrate:status   # what ran, what's pending (changes nothing)
npm run migrate          # runs every pending migration, in order
```

They read `MONGO_URI` from `.env`; to target another database, prefix the command with `MONGO_URI=mongodb://...`. Every migration is safe to run more than once (a second run changes nothing). A fresh database filled by `npm run seed` needs none of them: the seed marks them all as done. Only one run at a time: a lock in the `migrations` collection stops a second one (a crashed run's lock expires after 30 minutes).

The list, in the order `npm run migrate` runs them (each also has its own script, to run it alone by hand):

| # | Command | What it does | Added in |
|---|---------|--------------|----------|
| 1 | `npm run migrate:string-refs` | Turns string references into real ObjectIds | Phase 1 |
| 2 | `npm run migrate:drop-unused-indexes` | Creates `{category, createdAt, _id}`, then drops 6 unused product/variant indexes by name | Phase 6, Step 9 |
| 3 | `npm run migrate:product-search-text` | Fills `searchText` (the cleaned name, for search) | Phase 6, Step 6 |
| 4 | `npm run migrate:product-summary` | Fills `minPrice`, `maxPrice`, `inStock`, `hasDiscount` on every product | Phase 6, Step 5 |
| 5 | `npm run migrate:product-brand-key` | Fills `brandKey` (the cleaned brand, for the brand filter) | Phase 6 follow-up |
| 6 | `npm run migrate:mark-users-verified` | Marks users made before email verification as verified (`emailVerifiedAt` = their sign-up date) | Phase 8, Step 3 |
| 7 | `npm run migrate:count-dangling-references` | Counts orders of missing/deleted users and products of missing categories; changes nothing (fix products by hand) | Phase 9, Step 4 |
| 8 | `npm run migrate:fill-discount-object` | Fills `discount: { type, value }` from `discountType`/`discountValue` on products and variants. Run only when every server runs the "expand" code | Phase 9, Step 5 (deploy 2) |
| 9 | `npm run migrate:drop-old-discount-fields` | Removes `discountType`/`discountValue` from products and variants that have `discount` (keeps, and counts, any that don't). Run only when every server runs the "contract" code | Phase 9, Step 5 (deploy 3) |
| 10 | `npm run migrate:add-size-and-color-lists` | Gives the `size` and `color` attributes their starter lists (11 sizes, 18 colors); makes the attributes if they are missing. A list that has values already is left alone | Website, Step 1 |
| 11 | `npm run migrate:fill-variant-size-and-color` | Fills `sizeKey`/`colorKey` of variants whose typed text is exactly a listed value. Counts and shows every other text, changes none of them. Needs #10 first | Website, Step 1 |
| 12 | `npm run migrate:product-choices` | Fills `choices` on products: the sizes and colors that can be picked, each with its own "in stock", for the website's filters. Needs #11 first | Website, Step 2 |
| 13 | `npm run migrate:fill-size-heights` | Fills the heights (cm) of the starter sizes that have none, from the European size chart. A height the shop typed stays. Needs #10 first | Website, Step 11 |

Notes:
- New indexes are created by the app on start (Mongoose), but old ones are **never** dropped automatically: that's why #2 exists.
- On a real database, hide indexes before dropping them (`db.products.hideIndex('<name>')`), watch for a day, then run `npm run migrate` (or `migrate:drop-unused-indexes` alone). See [docs/phase-6-performance.md](docs/phase-6-performance.md), Step 9.
- When you add a migration: a new file `src/database/migrations/YYYY-MM-DD-<name>.ts` exporting `migration` (`id` = the file name), one line in `src/database/migrations/index.ts`, a `migrate:<name>` script in `package.json`, and a new row here.
