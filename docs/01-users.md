# Users feature (Nest)

## Location

```
src/users/
  schemas/user.schema.ts
  dto/create-user.dto.ts, update-user.dto.ts, pagination-query.dto.ts
  enums/role.enum.ts, gender.enum.ts
  users.controller.ts
  users.service.ts
  users.module.ts
```

## Schema fields

| Field | Notes |
|-------|--------|
| `email` | required, unique, lowercase, trim |
| `phone` | required, trim |
| `name` | required, trim |
| `role` | enum `admin` \| `user`, default `user` |
| `gender` | enum `male` \| `female`, optional: the website doesn't ask |
| `password` | required, `select: false`, bcrypt-hashed in hooks |
| `refreshTokenHash` | optional, `select: false`, bcrypt hash of current refresh JWT |
| timestamps | `createdAt`, `updatedAt` |

Password and `refreshTokenHash` are stripped in `toJSON` / `toObject` via `hidePassword` transform.

### Password hashing

- `pre('save')`: hashes when `password` is modified
- `pre('findOneAndUpdate')`: hashes if update payload contains `password` (supports plain or `$set`)
- Salt rounds: `10`

## Auth on routes

Controller class level:

```ts
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
```

**All user CRUD requires a valid JWT and `role: admin`.** The one exception is `/users/me` (any logged-in user, its own controller: [`me.controller.ts`](../src/users/me.controller.ts), registered first so `me` isn't read as an `:id`).  
Public user creation for signup goes through `POST /auth/register`, not `/users`.

## Routes

Base path: `/users`

| Method | Path | Auth | Body / query |
|--------|------|------|----------------|
| GET | `/users/me` | logged in | — (my own profile) |
| PATCH | `/users/me` | logged in | UpdateMeDto: `name`, `phone`, `gender` only; anything else is dropped (Phase 8) |
| POST | `/users` | admin | CreateUserDto |
| GET | `/users` | admin | `?page=&limit=` (defaults 1, 10) |
| GET | `/users/:id` | admin | — |
| PATCH | `/users/:id` | admin | UpdateUserDto (partial). A new role or password ends the user's current access tokens (Phase 8, Step 4) |
| DELETE | `/users/:id` | admin | — |
| GET | `/admin/users` | admin | For the dashboard: `search` (name, email or phone), `role`, `verified` (`true`/`false`: email confirmed), `blocked` (`true`/`false`), `sort` (`newest`/`oldest`), `page`, `limit`. Each with `orders` and `spent`. Never deleted accounts |
| GET | `/admin/users/:id` | admin | One of them |
| POST | `/admin/users/:id/block`, `/unblock` | admin | Blocked (`blockedAt`): logged out everywhere, login answers `403 ACCOUNT_BLOCKED`, refresh `401`, no admin emails. Nothing is deleted. In the audit log as `user.block` / `user.unblock` |
| GET | `/admin/users/totals`, `/admin/users/role-counts` | admin | The dashboard's number cards and tabs |

An admin can't block or delete their own account, or take away their own admin role: `409 OWN_ACCOUNT`. Another admin can do it for them.

### CreateUserDto

- `email` (`IsEmail`)
- `phone`, `name` (non-empty strings)
- `role` optional enum
- `gender` optional enum
- `password` string. Checked by the password policy (Phase 8, `src/auth/password-policy.ts`): 8 characters to 72 bytes, not the email or name, not a common password; otherwise `400 WEAK_PASSWORD` with `data.reason`

### List response shape (after interceptor)

```json
{
  "statusCode": 200,
  "message": "users retrieved successfully",
  "data": [ /* users without password */ ],
  "page": 1,
  "hasData": true,
  "totalPages": 3
}
```

## Service helpers used by Auth

Exported via `UsersModule.exports: [UsersService]`:

- `findByEmail(email)` — `.select('+password')` for login compare
- `findByIdWithRefreshToken(id)` — `.select('+refreshTokenHash')`
- `setRefreshTokenHash(userId, hash | null)`

## Errors

- Missing id → `404` `User {id} not found`
- Duplicate email → `409` `Email already exists`
- Non-admin / missing token → `401` / `403` via guards
