# Auth feature (Nest)

## Location

```
src/auth/
  auth.controller.ts
  auth.service.ts
  auth.module.ts
  dto/login.dto.ts, register.dto.ts, refresh-token.dto.ts
  schemas/session.schema.ts
  strategies/jwt.strategy.ts
  guards/jwt-auth.guard.ts, roles.guard.ts
  decorators/roles.decorator.ts
```

## Routes

Base path: `/auth`

| Method | Path | Auth | Status | Body | Response `data` |
|--------|------|------|--------|------|-----------------|
| POST | `/auth/register` | public | 201 | `RegisterDto` (CreateUserDto **without `role`**) | `{ accessToken, refreshToken, user }` |
| POST | `/auth/login` | public | 200 | `{ email, password }` | `{ accessToken, refreshToken, user }` |
| GET | `/auth/google` | public | 200 | — | `{ clientId }`; `null` = turned off, show no button |
| POST | `/auth/google` | public | 200 | `{ code, codeVerifier, redirectUri, nonce }` | `{ accessToken, refreshToken, user }`; logs in **or** makes the account |
| POST | `/auth/refresh` | public | 201 | `{ refreshToken }` | `{ accessToken, refreshToken }` (**new** refresh token) |
| POST | `/auth/web/login` | public + header | 200 | `{ email, password }` | `{ accessToken, user }`; the refresh token is in a cookie |
| POST | `/auth/web/refresh` | cookie + header | 200 | — | `{ accessToken }` and a **new** cookie |
| POST | `/auth/web/logout` | cookie + header | 200 | — | `null`; ends this browser's session, removes the cookie |
| POST | `/auth/logout` | JWT | 200 | — | `null` (revokes this device's session) |
| POST | `/auth/logout-all` | JWT | 200 | — | `null` (revokes every session of the user) |
| GET | `/auth/sessions` | JWT | 200 | — | active sessions: `{ id, userAgent, ip, createdAt, expiresAt, current }[]` |
| POST | `/auth/forgot-password` | public | 200 | `{ email }` | `null`, same answer for unknown emails (see [10-jobs.md](./10-jobs.md)) |
| POST | `/auth/reset-password` | public | 200 | `{ token, newPassword }` | `null`; revokes every session. `400 RESET_TOKEN_INVALID` |

## Register / login rules

- A **blocked** account (`blockedAt`, set by an admin): the right password answers `403 ACCOUNT_BLOCKED`, a wrong one `401` as always. Refreshing answers `401`.
- **Public register always creates `role: user`.** `RegisterDto` has no `role` field (stripped by `whitelist: true`), and `AuthService.register` forces `Role.User` (defense in depth). Admins are created via `POST /users` (admin-only).
- Wrong email or password → same `401` message: `Invalid email or password` (no leak of which one failed)
- Password hashing uses the User schema `pre('save')` hook via `UsersService.create`

## Continue with Google

Like a hotel that trusts a passport: we don't check who she is, Google does, and we read its answer.

1. The website sends her to Google with three random texts: `state` (is the answer for this browser?), `nonce` (is it for this login?) and the hash of a `codeVerifier` (PKCE: a stolen code is worth nothing without the text itself).
2. Google sends her back to the website with a `code`. It works once, for a few minutes.
3. The website gives it to `POST /auth/google`. Our backend swaps it at Google for her name and email. That needs `GOOGLE_CLIENT_SECRET`, so only the backend can.

**Whose account is it?** (`google-login.service.ts`)

| Google says | We do |
|---|---|
| A Google account that came before (`googleId`) | Log in |
| The email of an account that **proved** its email | Connect both. The password keeps working |
| The email of an account that **never** proved it | Connect, but remove the old password and end its sessions: maybe a stranger signed up with her email first |
| An email that isn't Google's own (not `gmail.com`, no company on Google) and has an account | `409 USE_PASSWORD`: Google can't speak for that mailbox today |
| A new email | A new account: no password, `phone: null` (her first order that isn't a gift fills it), email already verified |
| A team account | `403 STAFF_USE_PASSWORD` |

Other answers: `400 GOOGLE_FAILED` (start again), `403 GOOGLE_EMAIL_NOT_VERIFIED`, `403 ACCOUNT_BLOCKED`, `404 GOOGLE_OFF`, `502 GOOGLE_UNREACHABLE`.

An account without a password gets one with "forgot password". Until then `DELETE /users/me` answers `409 NO_PASSWORD`.

### Turning it on

Both settings or neither (then there is no button). In [Google Cloud](https://console.cloud.google.com/auth/overview), free:

1. Make a project, for example with the shop's name.
2. **Google Auth Platform → Get started**: the shop's name, your email, **External**.
3. **Clients → Create client → Web application**. Under **Authorized redirect URIs**, exactly:
   - `https://<the website>/api/account/google/back`
   - `http://localhost:3000/api/account/google/back` (for your own computer)
4. Put the two values where the backend runs: `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Never in chat or in the code.
5. **Audience → Publish app**. Before that, only the test users you list there can log in.

A new domain for the website needs its own line in step 3.

## Sessions (one per device)

Collection `sessions` ([schema](../src/auth/schemas/session.schema.ts)):

| Field | Meaning |
|---|---|
| `user` | ObjectId of the user |
| `tokenHash` | SHA-256 of the refresh token (`select: false`, never returned) |
| `familyId` | Shared by all rotations of one login |
| `userAgent`, `ip` | From the login request, shown in `GET /auth/sessions` |
| `revokedAt` | `null` while active |
| `replacedBy` | The session that took its place in a rotation (not set by a logout) |
| `expiresAt` | TTL index: MongoDB deletes the row after this date |

### Refresh token

- An **opaque random string** (32 random bytes, base64url), **not a JWT**. Lifetime: `REFRESH_TOKEN_TTL_DAYS` (default 30).
- Stored only as a SHA-256 hash. A fast hash is fine because the token is random (unguessable), and it lets us look the session up by hash.
- **Rotation:** every `/auth/refresh` revokes the presented session and creates a new one in the same family, in one transaction. The "use once" revoke is a single atomic `findOneAndUpdate`, so of parallel refreshes with the same token exactly one new token keeps working.
- **Reuse detection:** if an already-revoked token is presented again, the whole family is revoked (someone replayed a stolen or old token), and the device must log in again.
- **A lost answer:** a page that is reloaded, or a phone without signal, can miss the new token. So for 30 seconds the old one gets another answer, but only while **nobody has used** the new one, which is then revoked. There is still one working token per login, and a thief and the real user can't both go on: the second one to come back ends the family. `replacedBy` on the session says which one took its place.
- **Logout** ends the whole family, not only the session that the device knows.

### Web pages: the refresh token in a cookie

A browser has no safe place for a refresh token: any injected script can read `localStorage`. So web pages use `/auth/web/*` (`web-auth.controller.ts`), with the same accounts, sessions, rotation and limits:

- The cookie (`refresh-cookie.ts`) is `HttpOnly; SameSite=Strict; Path=/`, lives `REFRESH_TOKEN_TTL_DAYS`, and in production is also `Secure` and named `__Host-refresh_token` (the browser then ties it to one host). Elsewhere it's `refresh_token`, because local development is plain http.
- Every call needs the header `X-Web-Client: 1`, else `403 WEB_CLIENT_HEADER_REQUIRED`. Another website can't add it, which stops CSRF (`guards/web-client.guard.ts`).
- The access token is still sent as `Authorization: Bearer`. **A cookie alone never opens any other route.**
- Each cookie works once, as below: only one refresh at a time, **across all tabs**.

### ⚠️ Client contract (Flutter)

- After **every** refresh, store the **new** `refreshToken`. The old one is only good for a new answer, for 30 seconds, when this one got lost.
- Don't fire several refreshes in parallel with the same token: only one of the answers keeps working, and using another one later logs the device out. Queue requests behind a single in-flight refresh.

## JWT design (access token)

- Secret: `JWT_ACCESS_SECRET`; expiry: `JWT_ACCESS_EXPIRES`. Algorithm pinned to `HS256`; each token's header has `kid` (which secret signed it). Rotation: `JWT_ACCESS_SECRET_PREVIOUS` (Phase 8, Step 8; [13-security.md](./13-security.md))
- Payload: `{ sub: userId, email, role, sid: sessionId }`
- Sent as `Authorization: Bearer …`, verified by `JwtStrategy`
- Mostly stateless: the signature and expiry are checked without the database. Since Phase 8, one tiny Redis read per request also checks the user's "valid after" date (set on role change, delete, password change and logout-all), so those take effect at once. `JWT_ACCESS_EXPIRES`: default `15m`, at most `1h`. Plain `logout` (one device) ends that device's refresh token; its access token lives until it expires. See [13-security.md](./13-security.md).

## Guards and roles (for other modules)

### JwtAuthGuard

`AuthGuard('jwt')`: requires a valid access token. Puts on `request.user`:

```ts
{ userId, email, role, sessionId }   // type AuthenticatedUser
```

### Roles decorator + RolesGuard

- `@Roles(Role.Admin)` stores metadata key `roles`
- `RolesGuard`: if no roles metadata → allow (JWT alone is enough)
- If roles are required and `request.user.role` is not included → `403` `Admin access required`

### Typical patterns

1. **Admin only (users CRUD):** class `@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles(Role.Admin)`
2. **Any authenticated user (category reads):** class `@UseGuards(JwtAuthGuard, RolesGuard)`, method without `@Roles`
3. **Admin writes on same controller:** method-level `@Roles(Role.Admin)` on POST/PATCH/DELETE

## Circular DI

`AuthModule` ↔ `UsersModule` use `forwardRef`. Auth exports `JwtAuthGuard` and `RolesGuard` for other feature modules.
