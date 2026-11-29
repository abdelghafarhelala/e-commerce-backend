# Phase 1: Fix the bugs that are already in the code

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 0](./phase-0-dev-environment.md) done (Docker Mongo **replica set**, because Step 4 uses transactions).

## Why we need this phase

Before adding new features (cart, orders, payments), we fix the foundations. Every feature after this depends on **stock being correct**, **writes being all-or-nothing**, **prices being exact**, and **auth being safe**. Today none of these are guaranteed.

These are not "beginner mistakes". They are the **most common bugs in real production backends**, and they're exactly what senior developers look for in code review. Each one works fine when you test it by hand, alone, on your laptop. They only break with **two requests at the same time**, **a failure halfway through**, or **someone who sends what you didn't expect**.

| # | Bug | Where | What goes wrong in real life | Severity |
|---|---|---|---|---|
| 1.6 | Anyone can register as **admin** | `POST /auth/register` accepts `role` | A stranger sends `"role": "admin"` and owns your shop | 🔴 Critical |
| 1.5 | CORS allows **every website** | `main.ts`: `origin: true, credentials: true` | Any site can call your API from a logged-in admin's browser | 🟠 High |
| 1.1 | **Race condition** in stock | `adjustInventory()` read → calculate → save | Two requests at once: stock decreases once, but two sales happen. **Overselling** | 🔴 Critical |
| 1.2 | **Partial writes** (no transactions) | `create()`, `adjustInventory()`, `remove()` | A failure halfway leaves half-created products or stock with no history | 🟠 High |
| 1.3 | Money is not **guaranteed** to be an integer | Schema has no integer rule, seed inserts decimals | `0.1 + 0.2 = 0.30000000000000004`; totals drift; the API and the DB disagree | 🟠 High |
| 1.4 | **One refresh token per user** | `users.refreshTokenHash` | Login on the dashboard logs out the phone. No logout. A stolen token works for 30 days | 🟠 High |

### The rule for this whole phase

> **Reproduce the bug first. Then fix it. Then prove it's fixed.**

For each bug you write a test that **fails** on today's code. You fix the code. The same test **passes**. That test stays in the project forever, so the bug can never silently come back (a **regression test**).

### Order of work

We start with the quick security fixes (small changes, big risk), then the data-correctness bugs, and finish with the biggest change (sessions):

```
Step 0  Test setup (needed by every other step)
Step 1  1.6 Register as admin       ~1 hour
Step 2  1.5 CORS allowlist          ~1 hour
Step 3  1.1 Inventory race          ~half day
Step 4  1.2 Transactions            ~1 day
Step 5  1.3 Money as integers       ~half day
Step 6  1.4 Sessions & logout       ~2 days
```

**Git workflow:** one branch and one PR **per step** (`phase-1/register-role`, `phase-1/cors`, `phase-1/inventory-race`, …). Small PRs are how teams work: they're easier to review, easier to revert, and each one tells one story.

---

## Step 0: Test setup (e2e tests against a real database)

### Why
You can't "prove" a race condition or a rollback by clicking in Swagger. You need automated tests that send real HTTP requests to the real app with a real MongoDB.

We test against the **Docker Mongo** but a **separate database** (`ecommerce_test`), so tests never wipe your dev data.

### 0a. Problem you will hit immediately: tests don't use `main.ts`
Your `ValidationPipe` and CORS are set up in `main.ts`. But e2e tests create the app with `Test.createTestingModule(...)`, and **`main.ts` never runs**. So in tests there's no validation, and you'd be testing a different app than production.

→ Move the setup into one function that both `main.ts` and the tests call. Create `src/app.setup.ts`:
```ts
import { INestApplication, ValidationPipe } from '@nestjs/common';

/** Everything that must be the same in production and in tests. */
export function configureApp(app: INestApplication): void {
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { exposeDefaultValues: true },
    }),
  );
}
```
`main.ts` calls `configureApp(app)` instead of setting the pipe itself. (CORS stays in `main.ts` for now; Step 2 changes it.)

*Lesson: test the same app you ship. A test that passes on a differently configured app proves nothing.*

### 0b. Point tests at the test database
`test/setup-env.ts`:
```ts
// Runs before each test file. Real env vars win over .env (dotenv never overrides them).
process.env.NODE_ENV = 'test';
process.env.MONGO_URI =
  'mongodb://localhost:27018/ecommerce_test?replicaSet=rs0';
```
`test/jest-e2e.json`: add
```json
"setupFiles": ["<rootDir>/test/setup-env.ts"],
"testTimeout": 30000
```
`package.json`:
```json
"test:e2e": "jest --config ./test/jest-e2e.json --runInBand"
```
`--runInBand` runs test files **one after another**. They share one database, so running them in parallel would make them break each other (a race condition in your tests 🙂).

### 0c. A helper that every test uses
`test/utils/test-app.ts` should:
1. Build the app from `AppModule` and call `configureApp(app)`.
2. Expose `resetDb()`, which drops the test database (`app.get(getConnectionToken()).dropDatabase()`), so every test starts clean.
3. Expose `loginAsAdmin()`: create an admin with `userModel.create(...)` (so the password gets hashed), call `POST /auth/login`, and return the access token.
4. Expose `getModel(Name)`, so tests can check the database directly (e.g., "is there an orphan product?").

### 0d. Delete the broken default test
`test/app.e2e-spec.ts` tests `GET /` → `"Hello World!"`, which doesn't exist in this app, so it fails today. Delete it.

**Done when:** `npm run test:e2e` runs, connects to `ecommerce_test`, and your dev data in `ecommerce` is untouched.

---

## Step 1 (bug 1.6): Anyone can register as admin

### The bug
`AuthController.register()` takes a `CreateUserDto`, and `CreateUserDto` has:
```ts
@IsOptional()
@IsEnum(Role)
role?: Role;
```
That DTO was written for **admins creating users** (`POST /users`, admin-only). But it was reused for the **public** register endpoint. So anyone can call:
```http
POST /auth/register
{ "email": "x@x.com", "password": "1234", "role": "admin", ... }
```
and get an admin account, plus tokens, immediately.

This is called **mass assignment**: the API copies every field from the request into the database, including fields the client should never control.

### Reproduce (write the test first)
`test/auth.e2e-spec.ts`:
- `POST /auth/register` with `role: "admin"` → expect `data.user.role` to be `"user"`.
- It **fails** today (you get `"admin"`). 

### Fix
1. Create `src/auth/dto/register.dto.ts`:
   ```ts
   import { OmitType } from '@nestjs/swagger';
   import { CreateUserDto } from '../../users/dto/create-user.dto';

   export class RegisterDto extends OmitType(CreateUserDto, ['role'] as const) {}
   ```
   (`OmitType` from `@nestjs/swagger` also keeps the Swagger docs right.)
2. Use `RegisterDto` in `AuthController.register()`. Because `whitelist: true` is on, a `role` field in the body is now **silently removed**.
3. **Defense in depth:** in `AuthService.register()`, force the role anyway: `{ ...dto, role: Role.User }`. If someone changes the DTO later, the service still protects you.

### Decision to understand: strip vs reject
- `whitelist: true` (what you have): unknown fields are **removed** silently. Friendly to clients.
- `forbidNonWhitelisted: true`: unknown fields cause **400 Bad Request**. Stricter, and it shows attackers and buggy clients their mistake.
Turning on `forbidNonWhitelisted` globally can **break the Flutter app** if it sends any extra field. On a real team, that's a decision you discuss before shipping. For now, keep `whitelist`.

### After fixing a security bug: check if it was used
Fixing the code is half the job. Ask: **"Did anyone already use this hole?"**
```js
db.users.find({ role: "admin" }, { email: 1, createdAt: 1 })
```
Any admin you don't recognize = an incident. In production you'd also check logs from that time. *This step is what separates juniors from seniors.*

---

## Step 2 (bug 1.5): CORS is open to every website

### What CORS actually is (common misunderstanding)
CORS is a **browser** rule. When a web page on `evil.com` tries to call `api.yourshop.com`, the **browser** asks your API: "Do you allow `evil.com`?" Your current config answers **yes to everyone** (`origin: true`), and with `credentials: true` it allows cookies and auth too.

What CORS is **not**:
- It's **not authentication**. `curl`, Postman, and the **Flutter mobile app** ignore CORS completely. Only browsers enforce it.
- So CORS protects your **users' browsers** (for example the Flutter **web** admin dashboard), not your server.

### Fix
1. Add an env var: `CORS_ORIGINS=http://localhost:3000,https://admin.yourshop.com` (comma-separated). Add it to `env.validation.ts` and `.env.example`.
2. In `configureApp()` (or `main.ts`), use a function that checks the origin:
   ```ts
   const allowed = config.getOrThrow<string>('CORS_ORIGINS').split(',').map((o) => o.trim());

   app.enableCors({
     credentials: true,
     origin: (origin, callback) => {
       // No Origin header = not a browser (mobile app, curl, server-to-server).
       if (!origin) return callback(null, true);
       if (allowed.includes(origin)) return callback(null, true);
       // Flutter web in development runs on a random localhost port.
       if (isDev && /^http:\/\/localhost:\d+$/.test(origin)) return callback(null, true);
       return callback(null, false);
     },
   });
   ```

### Reproduce / prove
```bash
# Before the fix: an evil origin gets the "allowed" header back
curl -s -i -X OPTIONS http://localhost:3001/products \
  -H "Origin: https://evil.example" \
  -H "Access-Control-Request-Method: GET" | grep -i access-control-allow-origin
```
- Before: `Access-Control-Allow-Origin: https://evil.example` ❌
- After: no such header ✅. Repeat with an allowed origin, which should still get the header.

Turn this into an e2e test with `supertest` (`.options('/products').set('Origin', ...)`).

⚠️ **Tell the Flutter developer** which origins are allowed. If the Flutter web app runs on a URL that isn't in the list, it will break. Changing an API's behavior is a **team communication** task, not just a code task.

---

## Step 3 (bug 1.1): Race condition in inventory (overselling)

### The bug
`ProductsService.adjustInventory()`:
```ts
const variant = await this.variantModel.findById(variantId); // 1. READ   stock = 10
const balanceAfter = variant.stock + dto.quantity;            // 2. CALC   10 - 1 = 9
if (balanceAfter < 0) throw ...                               //    CHECK
variant.stock = balanceAfter;
await variant.save();                                         // 3. WRITE  stock = 9
```
Node.js is single-threaded, but **every `await` is a pause** where other requests run. Two requests at the same time:

```
Request A                     Request B
read stock = 10
                              read stock = 10
calc 10 - 1 = 9
                              calc 10 - 1 = 9
write stock = 9
                              write stock = 9     ← A's update is LOST
```
Two items left the warehouse, but stock only went down by 1. This is called a **lost update**, and the pattern is **read-modify-write** (or **check-then-act**). In checkout (Phase 3), this is how shops sell products they don't have.

### Myth: "Mongoose versioning (`__v`) protects me"
It doesn't. By default Mongoose only checks `__v` for **array** changes. For a normal field like `stock`, `save()` sends `{ $set: { stock: 9 } }` without checking anything.

### Reproduce
Write `scripts/race-inventory.ts` (or an e2e test). It should:
1. Log in as admin.
2. Take one variant and set its stock to exactly **10**.
3. Fire **20 requests at the same time**, each with `quantity: -1`:
   ```ts
   const results = await Promise.all(
     Array.from({ length: 20 }, () =>
       fetch(`${API}/products/variants/${id}/inventory/adjust`, {
         method: 'POST',
         headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
         body: JSON.stringify({ quantity: -1, reason: 'race test' }),
       }),
     ),
   );
   ```
4. Print: how many succeeded, the final stock, and the number of movements.

What a **correct** system must show: exactly **10 succeeded**, **10 failed** with "Insufficient stock", **final stock 0**, and **10 movements**.

What you'll likely see today: **more than 10 succeeded**, and the final stock doesn't match the number of sales. Screenshot it. That's your bug, proven.

### Fix: one atomic, conditional update
Let the **database** do the check and the change **in one operation**. MongoDB applies a single-document update atomically, so no other request can sneak in between:
```ts
const qty = dto.quantity; // e.g. -1 or +10
const filter =
  qty < 0
    ? { _id: variantId, stock: { $gte: -qty } } // only if enough stock
    : { _id: variantId };

const updated = await this.variantModel.findOneAndUpdate(
  filter,
  { $inc: { stock: qty } },
  { new: true }, // return the document AFTER the update
);

if (!updated) {
  // Either the variant doesn't exist, or there wasn't enough stock.
  const exists = await this.variantModel.exists({ _id: variantId });
  throw exists
    ? new BadRequestException('Insufficient stock')
    : new NotFoundException(`Variant ${variantId} not found`);
}

const balanceAfter = updated.stock; // the real value, from the database
```
- `$inc` = "add this number to the current value" (no reading in JavaScript).
- `stock: { $gte: 1 }` in the **filter** = the check happens **inside the same operation**.

Run the race script again: exactly 10 succeed ✅.

### The other approach (know it, compare it)
**Optimistic concurrency:** turn on `optimisticConcurrency: true` in the schema. Then `save()` fails with a `VersionError` if someone else changed the document after you read it, and you **retry**. It's useful when the change is too complex for one update query. For counters like stock, **atomic `$inc` is simpler and faster**. In Phase 12 you'll meet the SQL versions: `UPDATE … SET stock = stock - 1 WHERE stock >= 1` and `SELECT … FOR UPDATE`.

### Where else this pattern hides
Search your code for **"read, change in JS, save"** on any value that many requests can change at once. Today it's stock. Soon it's coupon usage counts, order numbers, and wallet balances. Same bug, same fix.

---

## Step 4 (bug 1.2): Partial writes → transactions

### The bug
Some operations write to **several documents**. If anything fails in the middle, the earlier writes **stay**:

| Method | Writes | What a mid-way failure leaves behind |
|---|---|---|
| `create()` | product → variant 1 → movement → variant 2 → … | A product with some variants missing, or with **no variants** (and your rule says every product has ≥ 1) |
| `adjustInventory()` | variant stock → movement | Stock changed but **no history** explaining it (the ledger is wrong) |
| `remove()` | `deleteMany` variants → delete product | Variants deleted, but the product still exists |
| `remove()` (archive) | product status → `updateMany` variants | Product archived, but variants still active |

"What can fail mid-way?" The network, a duplicate key, a validation error, the server restarting during a deploy… In production, **all of these happen**.

### Reproduce (easy and real)
Create a product with **2 variants**, where the **second** variant uses an explicit `sku` that **already exists** on another product:
- Today: the API returns `409 SKU already exists`… but check the DB: **the product was created anyway**, with only the first variant (an orphan). Then try the request again with a valid SKU: `409 Slug already exists`, because the half-created product is blocking it. 😬
- The test: after the 409, `productModel.countDocuments({ slug })` must be **0**.

For `adjustInventory()`, simulate the failure in a test: `jest.spyOn(movementModel, 'create').mockRejectedValueOnce(new Error('boom'))`, then check that **stock did not change**.

### Fix: a transaction
A transaction = "all of these writes happen, or **none** of them do" (**atomicity**, the A in ACID). This is why Phase 0 made Mongo a replica set.

Inject the connection in `ProductsService`:
```ts
constructor(
  @InjectConnection() private readonly connection: Connection,
  // ...models
) {}
```
Wrap the multi-document work:
```ts
return this.connection.transaction(async (session) => {
  const [product] = await this.productModel.create([{ ...productData }], { session });
  for (const input of variantInputs) {
    await this.createVariantDoc(product._id, slug, input, createdBy, session);
  }
  return product;
});
```
`connection.transaction()` starts the transaction, commits it if your function finishes, **aborts** (rolls back) if it throws, and **retries automatically** on temporary errors.

### The traps (this is where the real learning is)
1. **Forgetting `{ session }` on one query.** That query runs **outside** the transaction, so it is **not** rolled back. No error, no warning. Pass `session` to **every** read and write inside, including helpers like `createVariantDoc()` and `resolveSku()`'s `exists()` check.
2. **`Model.create()` needs the array form** with a session: `create([doc], { session })`. `create(doc, { session })` treats the options as a second document!
3. **No `Promise.all` inside one session.** Operations in one transaction must run **one after another**.
4. **Don't catch and hide errors inside the callback.** If you `try/catch` inside and don't re-throw, the transaction **commits** half the work. Catch **outside** (where you call `throwIfDuplicate`).
5. **The callback can run more than once** (automatic retries on `TransientTransactionError` / write conflicts). So **no side effects inside**: no emails, no HTTP calls to other services. Only DB writes. (Phase 4 solves "DB write + email" with the **Outbox pattern**.)
6. **Keep transactions short.** They hold locks; a slow transaction blocks other requests. MongoDB aborts transactions after **60 seconds** by default.
7. **Step 3 + Step 4 together:** the conditional `$inc` from Step 3 goes **inside** the transaction with `{ session }`. Atomic update = no race. Transaction = no partial write. You need **both**.

Run the reproduce tests again: no orphan product, and stock unchanged when the movement fails ✅.

---

## Step 5 (bug 1.3): Money must always be an integer

### What's actually going on (read carefully, it's subtle)
Your **API already uses integers**: `CreateVariantDto.price` has `@IsInt()`, and a comment says "price in cents". That's the right design: store money in the **smallest unit** (piasters for EGP, cents for USD). `15050` = 150.50 EGP.

But:
1. The **schema** only says `min: 0`. MongoDB happily stores `150.5`.
2. **My Phase 0 seed script** inserted **decimal** prices (`randomPrice()` returns things like `1234.56`), because `insertMany` doesn't go through your DTOs.
3. Your `minPrice`/`maxPrice` filters are `@IsInt()`, so they're meant for integer prices. With decimal data, filters and discounts behave inconsistently: `computeEffectivePrice()` does `Math.floor(price * percent / 100)`, which on `150.5` gives a rounded-**pound** discount instead of a piaster-exact one.

**The real lesson:** *validating at the API boundary (DTOs) is not enough.* Data also arrives through seed scripts, migrations, admin scripts, other services, and the Mongo shell. **The database must protect its own rules.**

### Why integers? (try it in `node`)
```js
0.1 + 0.2              // 0.30000000000000004
19.99 * 3              // 59.97000000000001
10 + 20                // 30   (piasters: always exact)
```
Floating-point numbers can't represent most decimals exactly. Add tax, discounts, and 3 items, and your order total is off by a piaster. Accountants will notice.

### Fix
1. **Schema-level rule** on `price`, `compareAtPrice` (variant) and `discountValue` (product & variant):
   ```ts
   @Prop({
     required: true,
     min: 0,
     validate: { validator: Number.isInteger, message: 'price must be an integer (minor units)' },
   })
   price!: number;
   ```
   ⚠️ `updateOne`/`findOneAndUpdate` **skip validators** unless you pass `runValidators: true`. Check every update query that touches prices. `updateVariant()` already passes it ✅.
2. **Fix the seed:** `randomPrice()` must return an integer in piasters, e.g. `faker.number.int({ min: 5_000, max: 500_000 })` (50.00 to 5,000.00 EGP).
3. **Find bad data** that's already there:
   ```js
   db.product_variants.countDocuments({ $expr: { $ne: ["$price", { $trunc: "$price" }] } })
   ```
   Here it's all seed data, so `npm run seed` fixes it. In a real project you'd write a **migration script**, and you'd hit the hard question: *"Is `150` here 150 pounds or 150 piasters?"* **When the unit isn't recorded, you can't migrate safely.** That's why you decide the money format **once, on day one**, and document it. (Migrations are covered properly in Phase 9.)
4. **Percentage validation:** `discountValue` with `discountType: percentage` must be 1–100. *This one turned out to be already handled* by `assertDiscountPair()`. When we wrote the test, it passed on the old code. That's still useful: the test now guards it (a **regression test**), and it's a reminder to **read the code before assuming a bug**.
5. **Rounding rule:** `Math.floor` on the discount means the customer pays the extra piaster. That's a **business decision**, so write it down in `docs/05-products.md`.
6. **Format only at the edge:** the API sends `15050`, and the Flutter app shows `150.50 EGP`. Document this in Swagger so the Flutter developer doesn't divide by 100 twice. 🙂

---

## Step 6 (bug 1.4): Sessions, logout, and refresh-token rotation

### The bug
`AuthService.issueTokens()` stores **one** `refreshTokenHash` on the user document:
- Log in on the **dashboard**, and the **phone**'s refresh token stops working (its hash was overwritten). Users get logged out randomly.
- There's **no logout**. The refresh token keeps working until it expires (30 days).
- If a refresh token is **stolen** (a leaked log, a malware extension, a lost phone), the attacker can create new access tokens for 30 days, and you can't stop it.

### Reproduce
1. Log in twice as the same user (two "devices"), saving both refresh tokens.
2. Refresh with the **first** token, and it fails with 401 ❌ (it should work: it's a different device).

### Fix: a `sessions` collection (one row per device)
```ts
@Schema({ timestamps: true, collection: 'sessions' })
export class Session {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true }) user;
  @Prop({ required: true, unique: true }) tokenHash: string;   // sha256 of the refresh token
  @Prop({ required: true, index: true }) familyId: string;      // all rotations of one login
  @Prop() userAgent?: string;
  @Prop() ip?: string;
  @Prop({ type: Date, default: null }) revokedAt: Date | null;
  @Prop({ type: Date, required: true }) expiresAt: Date;
}
// MongoDB deletes expired sessions automatically:
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
```

**The refresh token becomes a random string** (`crypto.randomBytes(32).toString('base64url')`), not a JWT. We store only its **SHA-256 hash**.
> *Why SHA-256 and not bcrypt (like passwords)?* bcrypt is slow on purpose, because passwords are short and guessable. A 32-byte random token can't be guessed, so a fast hash is safe. And SHA-256 always gives the same output, so you can **look the session up by hash** (`findOne({ tokenHash })`). With bcrypt you'd have to compare against every row.

**The flows:**
| Endpoint | What it does |
|---|---|
| `POST /auth/login` | Create a session (new `familyId`). Return the access token (JWT with `sid` = session id) + refresh token |
| `POST /auth/refresh` | **Rotation:** revoke the old session, create a new one in the **same family**, return a new pair |
| `POST /auth/logout` | Revoke the current session |
| `POST /auth/logout-all` | Revoke **all** of the user's sessions ("log me out everywhere") |
| `GET /auth/sessions` | (optional) List active devices |

### Reuse detection (how you catch a stolen token)
With rotation, each refresh token works **once**. If an **already-used** token comes back, either the attacker or the real user is replaying an old token, and you can't tell which. So you **revoke the whole family**, and both must log in again. The thief is locked out.

### Steps 3 and 4 come back here
- **Race:** the phone app fires 2 refresh requests at the same time with the same token. Without care, **both** succeed and you get 2 sessions from one token. → Revoke **atomically**:
  ```ts
  const old = await sessionModel.findOneAndUpdate(
    { tokenHash, revokedAt: null, expiresAt: { $gt: new Date() } },
    { revokedAt: new Date() },
    { session },
  );
  if (!old) { /* not found, expired, or ALREADY USED → reuse check → 401 */ }
  ```
- **Transaction:** "revoke old + create new" must be all-or-nothing, so wrap it in `connection.transaction()`.

The same two tools from Steps 3 and 4, in a completely different feature. That's why they're fundamentals.

### Trade-offs to understand
- **The access token still works after logout** until it expires (it's a stateless JWT, and the server doesn't check the DB). → Make it short: **15 minutes** instead of 90. (Or check `sid` against the sessions collection on every request: safer, but one more DB call per request. That's a real design trade-off.)
- Remove `refreshTokenHash` from the user schema. `JWT_REFRESH_SECRET` is no longer needed, so remove it from `env.validation.ts` and `.env.example`.
- ⚠️ **Breaking change:** all existing refresh tokens stop working, so every user must log in again once. The Flutter app needs to handle the **new refresh token on every refresh** (it must save the new one each time). **Talk to the Flutter developer before merging.** Plan the release together.

---

## Common errors and what they mean

| Error | Cause | Fix |
|---|---|---|
| `Transaction numbers are only allowed on a replica set member` / `does not support retryable writes` | `MONGO_URI` points to a standalone Mongo | Use the Docker URI with `?replicaSet=rs0` (Phase 0) |
| `MongoServerError: WriteConflict` / `TransientTransactionError` | Two transactions changed the same document | `connection.transaction()` retries automatically; if it keeps failing, your transactions are too long |
| Writes are **not** rolled back after an error | A query inside the transaction is missing `{ session }` | Pass `session` to **every** query inside, including helpers |
| `create()` inserted a strange extra document | `Model.create(doc, { session })` instead of `create([doc], { session })` | Use the array form |
| Transaction committed even though something failed | You caught the error **inside** the callback | Re-throw, or catch outside |
| e2e tests wiped your dev data | Tests used `ecommerce` instead of `ecommerce_test` | Check `test/setup-env.ts` and that `setupFiles` is in `jest-e2e.json` |
| Tests pass alone but fail together | Test files run in parallel on one database | `--runInBand`, plus `resetDb()` in `beforeEach` |
| Validation works in Swagger but not in tests | The test app doesn't call `configureApp()` | Use the shared setup function (Step 0a) |
| Integer validator doesn't fire on update | `findOneAndUpdate` without `runValidators: true` | Add it |
| Flutter web gets a CORS error after Step 2 | Its URL isn't in `CORS_ORIGINS` | Add it (or allow localhost ports in development) |
| Users keep getting logged out after Step 6 | The client keeps sending the **old** refresh token (it's revoked after rotation) | The client must save the new refresh token after every refresh |

---

## What actually happened when we built it (real problems)

Each bug was reproduced by a failing test before it was fixed. The real numbers:

| Bug | Test result on the OLD code |
|---|---|
| 1.6 | `role: "admin"` sent → account created as **admin** |
| 1.5 | Old build answered `Access-Control-Allow-Origin: https://evil.example` |
| 1.1 | 20 parallel `-1` on stock 10 → **20 succeeded**, final stock **7**, ledger said **−10** |
| 1.2 | Duplicate 2nd SKU → **orphan product**; failed movement → stock **10 → 7** with no history; failed delete → variants gone, product still there |
| 1.3 | DB accepted `price: 150.5` and `discountValue: 9.99` written directly |
| 1.4 | Two devices: the first device's refresh → **401** |

And the surprises along the way:

1. **Jest couldn't load `@nestjs/mongoose`** (`Must use import to load ES Module`). The `@nestjs/*` v12 packages are **ESM-only**. The app runs because Node 26 can `require()` ESM, but Jest has its own module loader. → Run Jest with `NODE_OPTIONS=--experimental-vm-modules` (now in the `test` and `test:e2e` scripts).
2. **The biggest bug wasn't on the list: every reference field was `Mixed`.** Session queries by user id returned nothing, which led to this finding: `@nestjs/mongoose` v12 only recognizes **`mongoose.Schema.Types.ObjectId`**. With `type: Types.ObjectId` (the BSON class, which all schemas used), its `isMongooseSchemaType()` check fails. It then treats the class as a **nested sub-schema with no props**, i.e. `{}` → `Mixed`. Consequences since day one:
   - ids sent as strings were **stored as strings** (old database: all 5 `products.category` and 2 `categories.parent`)
   - queries by string id **silently matched nothing**, so `DELETE /products/:id/variants/:variantId` **always** answered "Cannot delete the last variant"
   → All schemas now use `MongooseSchema.Types.ObjectId`; a regression test checks every ref path is `ObjectId`; and `npm run migrate:string-refs` converts existing string ids (idempotent: safe to run twice).
   *Lessons: (a) a "no results" bug can be a **type** bug; (b) check the real BSON types in the database, not what `JSON.stringify` shows you (strings and ObjectIds look identical in JSON); (c) after a major version upgrade, old patterns can **silently** change meaning.*
3. **The percentage check already existed.** The test for "discount > 100%" passed on the old code. It stays as a regression test, and the guide was corrected. *Read the code before assuming a bug.*
4. **Kept `/auth/refresh` returning 201.** 200 would be more conventional, but changing a status code can break a client for no real benefit. *Don't change API contracts by accident.*
5. **Transactions + concurrency = write conflicts.** With Step 4, the 20 parallel stock updates hit `WriteConflict` inside transactions. `connection.transaction()` retries them automatically, so the race test still gives exactly 10 successes.
6. **Prettier reformatted unrelated files.** Running `prettier --write src` touched files this work didn't change. They were reverted so the PR shows only real changes. *Format only the files you changed.*
7. **The lint check found pre-existing errors on `master`** (21 in `src`). This branch has fewer (10), and none new in `src`. The e2e tests got an ESLint override for `no-unsafe-*` because supertest's `res.body` is `any`.

**Still to do by hand:**
- The old Homebrew database (`e-commerceApp`) has **5 admin accounts**. Confirm they're all yours.
- If you ever use that old data again, run `MONGO_URI=<old uri> npm run migrate:string-refs` first.
- Tell the Flutter developer about: the CORS allowlist, storing the **new** refresh token after every refresh, the new logout endpoints, and prices in piasters.

## Done checklist

- [x] `npm run test:e2e` runs against `ecommerce_test` and never touches dev data
- [x] **1.6** Test: register with `role: "admin"` gives `user`. Checked the DBs for admins (old db: 5 to confirm by hand)
- [x] **1.5** Test: an unknown origin gets no `Access-Control-Allow-Origin`; an allowed origin does
- [ ] Flutter developer informed (CORS allowlist, refresh-token rotation, logout endpoints, prices in piasters)
- [x] **1.1** Race test: 20 parallel `-1` on stock 10 gives exactly 10 successes, stock 0, 10 movements
- [x] **1.2** Test: product create with a duplicate 2nd SKU leaves **no** product. Test: failed movement leaves stock unchanged
- [x] **1.3** Schema rejects non-integer prices; seed uses piasters; the bad-data query returns 0; percentage 1–100 has a test
- [x] **1.4** Two devices work at the same time; logout works; reusing an old refresh token revokes the family; parallel refresh with one token gives only one success
- [ ] One PR (one commit per step, since the steps build on each other), merged into `master`
- [x] `docs/` updated (02-auth, 05-products, 00-overview env table)

## Concepts you should be able to explain after this phase

- Mass assignment, and why public and admin DTOs are different classes
- What CORS protects, and what it doesn't (it's not authentication)
- Read-modify-write / lost update, and why `await` creates the gap even in single-threaded Node
- Atomic conditional updates (`$inc` + condition in the filter) vs optimistic concurrency (versions + retry)
- ACID atomicity, and what a transaction does and doesn't solve (it doesn't fix races by itself)
- Why the callback of a transaction must not have side effects
- Why money is stored in minor units, and why the database must enforce its own rules
- Sessions vs stateless JWTs, refresh token rotation, and reuse detection
- Why a fast hash is fine for random tokens but not for passwords
- What a regression test is, and why every bug fix should come with one
- Why changing an API needs communication with the client developers
