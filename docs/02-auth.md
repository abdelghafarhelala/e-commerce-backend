# Auth feature (Nest)

## Location

```
src/auth/
  auth.controller.ts
  auth.service.ts
  auth.module.ts
  dto/login.dto.ts, refresh-token.dto.ts
  strategies/jwt.strategy.ts
  guards/jwt-auth.guard.ts, roles.guard.ts
  decorators/roles.decorator.ts
```

## Routes (public — no JWT)

Base path: `/auth`

| Method | Path | Status | Body | Response `data` |
|--------|------|--------|------|-----------------|
| POST | `/auth/register` | 201 | same as CreateUserDto | `{ accessToken, refreshToken, user }` |
| POST | `/auth/login` | 200 (`@HttpCode(OK)`) | `{ email, password }` | `{ accessToken, refreshToken, user }` |
| POST | `/auth/refresh` | 201 | `{ refreshToken }` | `{ accessToken, refreshToken }` only |

Password hashing on register uses the User schema `pre('save')` hook via `UsersService.create`.

## Login / register rules

- Wrong email or password → same `401` message: `Invalid email or password` (no leak which failed)
- Login uses `bcrypt.compare` against stored hash
- Tokens issued after successful register/login; refresh token bcrypt-hashed into `user.refreshTokenHash`
- One active refresh token per user (new login/refresh replaces the hash)

## JWT design

### Access token

- Secret: `JWT_ACCESS_SECRET`
- Expiry: `JWT_ACCESS_EXPIRES`
- Payload: `{ sub: userId, email, role }`
- Sent by clients as `Authorization: Bearer …`
- Verified by `JwtStrategy` (`ExtractJwt.fromAuthHeaderAsBearerToken`)

### Refresh token

- Secret: `JWT_REFRESH_SECRET` (different from access)
- Expiry: `JWT_REFRESH_EXPIRES`
- Payload: `{ sub: userId }`
- Verified in `AuthService.refresh`; must also match stored `refreshTokenHash`

## Guards and roles (for other modules)

### JwtAuthGuard

`AuthGuard('jwt')` — requires valid access token. Puts on `request.user`:

```ts
{ userId, email, role }
```

### Roles decorator + RolesGuard

- `@Roles(Role.Admin)` stores metadata key `roles`
- `RolesGuard`: if no roles metadata → allow (JWT alone is enough)
- If roles required and `request.user.role` not included → `403` `Admin access required`

### Typical patterns

1. **Admin only (users CRUD):** class `@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles(Role.Admin)`
2. **Any authenticated user (category reads):** class `@UseGuards(JwtAuthGuard, RolesGuard)`, method without `@Roles`
3. **Admin writes on same controller:** method-level `@Roles(Role.Admin)` on POST/PATCH/DELETE

## JwtModule

Registered with access secret/expiry. Refresh signing uses explicit `secret` / `expiresIn` in `signAsync` options.

## Circular DI

`AuthModule` ↔ `UsersModule` use `forwardRef`. Auth exports `JwtAuthGuard` and `RolesGuard` for other feature modules.
