# Overview — Nest bootstrap and architecture

## Purpose

Backend API for an e-commerce system. Admin dashboard (Flutter) and a future shopper app consume these endpoints.

## Entry and config

- [`src/main.ts`](../src/main.ts): creates the Nest app, calls `configureApp()` from [`src/app.setup.ts`](../src/app.setup.ts) (CORS allowlist from `CORS_ORIGINS` + global `ValidationPipe` with `whitelist: true`, `transform: true`, `exposeDefaultValues: true`; e2e tests call the same function), sets up Swagger at `/docs` when `NODE_ENV !== production`, listens on `PORT` read from `ConfigService` (default `3001`).
- [`src/app.module.ts`](../src/app.module.ts): loads `ConfigModule` globally, validates env with Joi, connects Mongo via `MongooseModule.forRootAsync` reading `MONGO_URI`, imports `UsersModule`, `AuthModule`, `CategoriesModule`, `ProductsModule`, `AttributesModule`, registers global `ResponseInterceptor` and `AllExceptionsFilter`.

## Environment (`.env`)

All keys are validated at startup by Joi ([`src/config/env.validation.ts`](../src/config/env.validation.ts)), and the app refuses to start if any are invalid. Template: [`.env.example`](../.env.example).

| Key | Role |
|-----|------|
| `NODE_ENV` | `development` \| `test` \| `production` (default `development`). Swagger is off in production, and the seed refuses to run there |
| `MONGO_URI` | Mongo connection string. Docker: `mongodb://localhost:27018/ecommerce?replicaSet=rs0` (replica set, so transactions work) |
| `REDIS_URL` | Redis (Docker: `redis://localhost:6379`). Not used yet; needed from Phase 5 |
| `PORT` | HTTP port (default `3001`) |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` / `SEED_PRODUCTS` | Used by `npm run seed` only |
| `JWT_ACCESS_SECRET` | Signs/verifies access tokens |
| `JWT_ACCESS_EXPIRES` | Access token TTL (e.g. `90m`) |
| `REFRESH_TOKEN_TTL_DAYS` | Session / refresh token lifetime in days (default `30`). Refresh tokens are opaque strings in the `sessions` collection, not JWTs |
| `SHIPPING_FEE` / `FREE_SHIPPING_THRESHOLD` | Checkout shipping in piasters (defaults `5000` = 50 EGP, free from `100000` = 1,000 EGP) |
| `CORS_ORIGINS` | Comma-separated browser origins allowed with credentials. Outside production any `http://localhost:<port>` is also allowed |

## Local infrastructure and tooling

- **Tests:** `npm run test:e2e` runs e2e tests ([`test/`](../test)) against the Docker Mongo, database `ecommerce_test` (set in `test/setup-env.ts`; the helper refuses any db not ending in `_test`). Jest runs with `--experimental-vm-modules` because `@nestjs/*` v12 packages are ESM-only.
- **Schemas:** reference fields must use `MongooseSchema.Types.ObjectId` (`import { Schema as MongooseSchema } from 'mongoose'`). `Types.ObjectId` silently becomes `Mixed` with `@nestjs/mongoose` v12. Money fields use the `integerMinorUnits` validator ([`src/common/validators/money.ts`](../src/common/validators/money.ts)).
- **Migrations:** [`src/database/migrations/`](../src/database/migrations), run via npm scripts (e.g. `npm run migrate:string-refs`).

- [`docker-compose.yml`](../docker-compose.yml): `mongo` (8.0, single-member replica set `rs0`, port **27018**) and `redis` (7, port 6379), both with healthchecks.
- Swagger UI at `/docs` (set up in `main.ts`; the `@nestjs/swagger` CLI plugin in `nest-cli.json` reads DTOs + class-validator decorators automatically). Controllers carry `@ApiTags`, and guarded ones carry `@ApiBearerAuth`.
- [`src/database/seed.ts`](../src/database/seed.ts): deterministic (`faker.seed(42)`), idempotent dev seed. Uses `create()` for users (so the password hook runs) and batched `insertMany` for products, variants, and movements.

## Module map

```
AppModule
├── ConfigModule (global)
├── MongooseModule.forRootAsync
├── UsersModule
├── AuthModule  (imports UsersModule via forwardRef)
├── CategoriesModule
├── ProductsModule
├── AttributesModule
├── StorefrontModule  (public /store reads; uses ProductsService + CategoriesService)
├── CartModule        (guest + user carts; exports CartService)
├── AddressesModule   (address book; exports AddressesService)
└── OrdersModule      (checkout, orders, admin orders; uses CartService + AddressesService)
```

## Request / response conventions

### Success body (all routes)

Produced by [`ResponseInterceptor`](../src/common/interceptors/response.interceptor.ts):

```json
{
  "statusCode": 200,
  "message": "success or custom @ResponseMessage",
  "data": {}
}
```

Paginated lists also include `page`, `hasData`, `totalPages` when the service returns `{ data, page, totalPages }`.

Default HTTP status: `201` for `POST` unless `@HttpCode` overrides (login uses `200`). `statusCode` in the JSON body matches the HTTP status.

### Error body

Produced by [`AllExceptionsFilter`](../src/common/filters/all-exceptions.filter.ts):

```json
{
  "statusCode": 401,
  "message": "single string (arrays joined)",
  "data": null
}
```

### Auth header

Protected routes expect:

```http
Authorization: Bearer <accessToken>
```

Bodies must be JSON (`Content-Type: application/json`), not form-data.

## Important patterns already used

- Schema `timestamps: true` → `createdAt` / `updatedAt`
- Mongo `_id` exposed as `id` via `toJSON: { virtuals: true }`
- Duplicate unique keys (email/slug) mapped from Mongo `11000` → `ConflictException`
- Roles: `admin` | `user` (`src/users/enums/role.enum.ts`)
- Gender: `male` | `female`
