# E-commerce API

Backend API (NestJS + MongoDB) for an e-commerce system. It is used by a Flutter admin dashboard and a future shopper app.

## Requirements

- Node.js 22+
- Docker ([Docker Desktop](https://www.docker.com/products/docker-desktop/) or [OrbStack](https://orbstack.dev/))

## Getting started

```bash
cp .env.example .env      # then set real JWT secrets
npm install
npm run db:up             # MongoDB (replica set, port 27018) + Redis (6379)
npm run seed              # admin + categories + attributes + 1,000 products
npm run start:dev
```

- API: http://localhost:3001
- API docs (Swagger): http://localhost:3001/docs (not exposed when `NODE_ENV=production`)
- Admin login: `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` from your `.env`
- Seeded normal users: `user1@example.com` … `user20@example.com`, password `User12345`

## Scripts

| Script | What it does |
|---|---|
| `npm run db:up` | Start Mongo + Redis and wait until they are healthy |
| `npm run db:down` | Stop them (data is kept) |
| `npm run db:reset` | Stop them **and delete all data**, then start fresh |
| `npm run shop:prepare` | A new, empty database for a real shop: admin, categories, sizes, colors. Deletes nothing. [How](docs/19-ads.md) |
| `npm run seed` | Wipe and re-create dev data (refuses to run in production, and on a database with orders or data it didn't make). `SEED_PRODUCTS=100000 npm run seed` for a bigger dataset |
| `npm run start:dev` | Run the API with hot reload |
| `npm run build` | Compile to `dist/` |
| `npm test` / `npm run test:e2e` | Unit / end-to-end tests |
| `npm run test:cov:all` | Unit + e2e with one coverage report (fails under the floor); more in [docs/15-testing.md](docs/15-testing.md) |
| `npm run lint` | ESLint (with auto-fix) |

## Configuration

Every env var is validated at startup ([src/config/env.validation.ts](src/config/env.validation.ts)). If one is missing or invalid, the app refuses to start and lists every problem. See [.env.example](.env.example) for the full list.

## Documentation

- [docs/](docs/README.md): how each module works
- [docs/ROADMAP.md](docs/ROADMAP.md): the backend learning roadmap for this project
