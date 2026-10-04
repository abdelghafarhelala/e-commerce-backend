# Overview — Nest bootstrap and architecture

## Purpose

Backend API for an e-commerce system. Admin dashboard (Flutter) and a future shopper app consume these endpoints.

## Entry and config

- [`src/main.ts`](../src/main.ts): creates the Nest app, enables CORS (`origin: true`, `credentials: true`), registers global `ValidationPipe` with `whitelist: true`, `transform: true`, `exposeDefaultValues: true`, listens on `process.env.PORT ?? 3000` (local `.env` sets `PORT=3001`).
- [`src/app.module.ts`](../src/app.module.ts): loads `ConfigModule` globally, connects Mongo via `MongooseModule.forRootAsync` reading `MONGO_URI`, imports `UsersModule`, `AuthModule`, `CategoriesModule`, `ProductsModule`, `AttributesModule`, registers global `ResponseInterceptor` and `AllExceptionsFilter`.

## Environment (`.env`)

| Key | Role |
|-----|------|
| `MONGO_URI` | Mongo connection string |
| `PORT` | HTTP port (local: `3001`) |
| `JWT_ACCESS_SECRET` | Signs/verifies access tokens |
| `JWT_ACCESS_EXPIRES` | Access token TTL (e.g. `90m`) |
| `JWT_REFRESH_SECRET` | Signs/verifies refresh tokens |
| `JWT_REFRESH_EXPIRES` | Refresh token TTL (e.g. `30d`) |

## Module map

```
AppModule
├── ConfigModule (global)
├── MongooseModule.forRootAsync
├── UsersModule
├── AuthModule  (imports UsersModule via forwardRef)
├── CategoriesModule
├── ProductsModule
└── AttributesModule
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
