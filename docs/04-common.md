# Common layer (Nest)

## Response message decorator

[`src/common/decorators/response-message.decorator.ts`](../src/common/decorators/response-message.decorator.ts)

```ts
@ResponseMessage('users retrieved successfully')
```

Stores metadata; interceptor reads it. Default message if missing: `"success"`.

## Response interceptor

[`src/common/interceptors/response.interceptor.ts`](../src/common/interceptors/response.interceptor.ts)

- Global via `APP_INTERCEPTOR`
- Wraps controller return value into `{ statusCode, message, data }`
- Detects paginated payloads `{ data: array, page, totalPages }` and adds `hasData`, `page`, `totalPages`
- Detects cursor pages `{ data: array, nextCursor, hasMore }` (storefront list, Phase 6) and puts `nextCursor` and `hasMore` next to `data`
- Sets HTTP status from `@HttpCode` metadata, else `201` for POST / `200` otherwise

## Exception filter

[`src/common/filters/all-exceptions.filter.ts`](../src/common/filters/all-exceptions.filter.ts)

- Global via `APP_FILTER`
- Catches all exceptions
- HttpException → its status + message (string, or array joined with `", "`)
- Unknown → `500` `Internal server error`
- Body always `{ statusCode, message, data: null }`

## Validation

Global in `main.ts`:

- `whitelist: true` — strips unknown DTO properties
- `transform: true` — coerces query/body types (e.g. page/limit to numbers)
- `exposeDefaultValues: true` — applies DTO default values

## CORS

Enabled for all origins with credentials so Flutter web on a different port can call the API.
