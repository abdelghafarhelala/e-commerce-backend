# Project notes

## Database migrations

Migrations live in [`src/database/migrations/`](src/database/migrations) and run with npm scripts. Each one reads `MONGO_URI` from `.env`; to target another database, prefix the command with `MONGO_URI=mongodb://...`. Every migration is safe to run more than once (a second run changes nothing).

Run them **in this order** on any database that existed before the change (dev, staging, production). A fresh database filled by `npm run seed` needs none of them.

| # | Command | What it does | Added in |
|---|---------|--------------|----------|
| 1 | `npm run migrate:string-refs` | Turns string references into real ObjectIds | Phase 1 |
| 2 | `npm run migrate:product-summary` | Fills `minPrice`, `maxPrice`, `inStock`, `hasDiscount` on every product | Phase 6, Step 5 |
| 3 | `npm run migrate:product-search-text` | Fills `searchText` (the cleaned name, for search) | Phase 6, Step 6 |
| 4 | `npm run migrate:drop-unused-indexes` | Creates `{category, createdAt, _id}`, then drops 6 unused product/variant indexes by name | Phase 6, Step 9 |
| 5 | `npm run migrate:product-brand-key` | Fills `brandKey` (the cleaned brand, for the brand filter) | Phase 6 follow-up |
| 6 | `npm run migrate:mark-users-verified` | Marks users made before email verification as verified (`emailVerifiedAt` = their sign-up date) | Phase 8, Step 3 |

```bash
npm run migrate:string-refs
npm run migrate:product-summary
npm run migrate:product-search-text
npm run migrate:drop-unused-indexes
npm run migrate:product-brand-key
npm run migrate:mark-users-verified
```

Notes:
- New indexes are created by the app on start (Mongoose), but old ones are **never** dropped automatically: that's why #4 exists.
- On a real database, hide indexes before dropping them (`db.products.hideIndex('<name>')`), watch for a day, then run #4. See [docs/phase-6-performance.md](docs/phase-6-performance.md), Step 9.
- When you add a migration: a new file `src/database/migrations/YYYY-MM-DD-<name>.ts`, a `migrate:<name>` script in `package.json`, and a new row here.
