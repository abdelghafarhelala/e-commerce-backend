# Phase 0: Development environment

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Branch: `phase-0/dev-environment`

## Why we need this phase

Right now the app runs because **your laptop** happens to have the right things installed: a MongoDB server (from Homebrew, running on port `27017`) and a `.env` file that only you have. That causes four problems:

| Problem today | What goes wrong | What Phase 0 adds |
|---|---|---|
| Your MongoDB is a **standalone** server | MongoDB **transactions do not work** on a standalone server. Phase 1 (inventory fix) and Phase 3 (checkout) need transactions. You'd get: `Transaction numbers are only allowed on a replica set member or mongos` | MongoDB as a **replica set** in Docker |
| No Redis | Queues, caching, rate limiting, and locks (Phases 5, 6, 8) all need Redis | Redis in Docker |
| A new teammate can't run the project | They don't know which Mongo version, which env vars, or what values to use | `docker-compose.yml` + `.env.example` + README "Getting started" |
| A missing env var crashes the app **later**, inside a request | e.g. a typo in `JWT_REFRESH_SECRET` is only noticed when someone logs in | **Check config at startup**, so the app refuses to start and tells you exactly what's wrong |
| The DB has only a few hand-made records | You can't test performance, pagination, or filters. Every bug only shows up with real amounts of data | A **seed script** that creates an admin + realistic data in one command |
| The Flutter dev has to read code or ask you to know the API | Slow and error-prone | **Swagger** docs at `/docs`, generated from your DTOs |

On a real team, this is the first thing you look for in a new project: *"How do I run it locally?"* A good project answers that in 3 commands.

**The goal, the "done" test for this phase:**
```bash
git clone <repo> && cd e-commerce
cp .env.example .env
docker compose up -d
npm install && npm run seed && npm run start:dev
```
…and everything works: login as admin, see products, open Swagger.

---

## Step 1: Install Docker

`docker` is not installed on your Mac yet. Install **one** of these:
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (official)
- [OrbStack](https://orbstack.dev/) (lighter and faster on Mac, same `docker` commands)

Check that it works:
```bash
docker --version
docker compose version
```

**Concept: what Docker gives you.** A container is a small, isolated Linux machine running one program (Mongo, Redis). The version is pinned in a file, so everyone on the team runs **exactly** the same database. You can delete it and recreate it in seconds.

---

## Step 2: `docker-compose.yml` with MongoDB (replica set) and Redis

Create `docker-compose.yml` in the project root:

```yaml
services:
  mongo:
    image: mongo:8.0
    container_name: ecommerce-mongo
    # Port 27018 (not 27017) because your Homebrew MongoDB already uses 27017.
    command: ["--replSet", "rs0", "--bind_ip_all", "--port", "27018"]
    ports:
      - "27018:27018"
    volumes:
      - mongo_data:/data/db
    # The healthcheck also initializes the replica set the first time.
    healthcheck:
      test: >
        mongosh --port 27018 --quiet --eval
        "try { rs.status().ok } catch (e) { rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: 'localhost:27018' }] }).ok }"
      interval: 5s
      timeout: 10s
      retries: 30

  redis:
    image: redis:7-alpine
    container_name: ecommerce-redis
    ports:
      - "6379:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      retries: 10

volumes:
  mongo_data:
  redis_data:
```

Start it:
```bash
docker compose up -d
docker compose ps          # both should become "healthy"
```

### Line by line: what matters
- `--replSet rs0`: start Mongo as a member of a replica set called `rs0`. A replica set normally has 3 servers (1 primary + 2 copies) for safety. Locally we use **1 member**, which is enough to unlock transactions.
- `rs.initiate(...)`: a replica set must be "initiated" once. The healthcheck runs it automatically the first time and only checks the status afterwards.
- `host: 'localhost:27018'`: the address the replica set announces to clients. Your Nest app runs on the Mac (not in Docker), so it must be an address the Mac can reach.
- `volumes`: data is saved outside the container, so `docker compose down` keeps your data. `docker compose down -v` deletes it (a clean start).
- `healthcheck`: lets you (and later CI) wait until the DB is really ready, not just "started".

### Prove that transactions work
```bash
docker exec -it ecommerce-mongo mongosh --port 27018 --eval '
  const s = db.getMongo().startSession();
  s.startTransaction();
  s.getDatabase("ecommerce").test.insertOne({ ok: 1 });
  s.commitTransaction();
  print("transactions work ✅");
'
```
Try the same thing against your Homebrew Mongo on `27017` and you'll see the error from the table above. **Seeing both is the lesson.**

### Your old data
Your current data lives in the Homebrew Mongo. Two options:
- **Start fresh** (recommended): the seed script (Step 5) will create better data.
- **Copy it**: `mongodump --uri "<old uri>" --out ./dump` then `mongorestore --uri "mongodb://localhost:27018/?replicaSet=rs0" ./dump`.

When you're happy with the Docker version, you can stop Homebrew's Mongo: `brew services stop mongodb-community`.

---

## Step 3: Environment variables (`.env.example` + validation at startup)

### 3a. Update `.env`
```env
NODE_ENV=development
PORT=3001

MONGO_URI=mongodb://localhost:27018/ecommerce?replicaSet=rs0
REDIS_URL=redis://localhost:6379

JWT_ACCESS_SECRET=<long random string>
JWT_ACCESS_EXPIRES=90m
JWT_REFRESH_SECRET=<a different long random string>
JWT_REFRESH_EXPIRES=30d

SEED_ADMIN_EMAIL=admin@example.com
SEED_ADMIN_PASSWORD=<choose one>
```
Generate strong secrets with: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

### 3b. Create `.env.example` (committed to git)
Same keys, **fake values**. This is the "documentation" of what the app needs:
```env
NODE_ENV=development
PORT=3001
MONGO_URI=mongodb://localhost:27018/ecommerce?replicaSet=rs0
REDIS_URL=redis://localhost:6379
JWT_ACCESS_SECRET=change-me-to-a-long-random-string-at-least-32-chars
JWT_ACCESS_EXPIRES=90m
JWT_REFRESH_SECRET=change-me-to-another-long-random-string-32-chars
JWT_REFRESH_EXPIRES=30d
SEED_ADMIN_EMAIL=admin@example.com
SEED_ADMIN_PASSWORD=Admin12345
```
Rule: **`.env` = real values, never committed. `.env.example` = shape only, always committed.** Your `.gitignore` already ignores `.env` ✅.

### 3c. Validate config at startup
```bash
npm i joi
```
Create `src/config/env.validation.ts`:
```ts
import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  PORT: Joi.number().port().default(3001),

  MONGO_URI: Joi.string()
    .uri({ scheme: ['mongodb', 'mongodb+srv'] })
    .required(),
  REDIS_URL: Joi.string().uri({ scheme: ['redis', 'rediss'] }).required(),

  JWT_ACCESS_SECRET: Joi.string().min(32).required(),
  JWT_ACCESS_EXPIRES: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().min(32).required(),
  JWT_REFRESH_EXPIRES: Joi.string().required(),

  SEED_ADMIN_EMAIL: Joi.string().email().optional(),
  SEED_ADMIN_PASSWORD: Joi.string().min(8).optional(),
});
```
Use it in `app.module.ts`:
```ts
ConfigModule.forRoot({
  isGlobal: true,
  validationSchema: envValidationSchema,
  validationOptions: { abortEarly: false }, // report ALL errors at once
}),
```
Now the manual `if (!uri) throw ...` in `MongooseModule.forRootAsync` isn't needed anymore. Use `configService.getOrThrow('MONGO_URI')`.

Also change `main.ts` to read the port from `ConfigService` instead of `process.env.PORT ?? 3000`, so the default lives in one place (the schema).

**Try it:** delete `JWT_REFRESH_SECRET` from `.env` and run the app. It should stop immediately with a clear message. Then set it to `"abc"` (too short) and see the error again.

**Concept: fail fast.** It's much better for the app to crash at startup (when the developer is watching) than at 3 a.m. in production on the first login request.

---

## Step 4: Swagger API docs

```bash
npm i @nestjs/swagger
```

In `main.ts`, before `app.listen`:
```ts
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

const config = new DocumentBuilder()
  .setTitle('E-commerce API')
  .setVersion('1.0')
  .addBearerAuth() // adds the "Authorize" button for JWT
  .build();
const document = SwaggerModule.createDocument(app, config);
SwaggerModule.setup('docs', app, document, {
  swaggerOptions: { persistAuthorization: true },
});
```

In `nest-cli.json`, enable the Swagger **CLI plugin**. It reads your DTO classes and `class-validator` decorators at build time, so you don't have to write `@ApiProperty()` on every field:
```json
{
  "compilerOptions": {
    "deleteOutDir": true,
    "plugins": [
      {
        "name": "@nestjs/swagger",
        "options": { "classValidatorShim": true, "introspectComments": true }
      }
    ]
  }
}
```

Then add, per controller:
- `@ApiTags('products')` on the controller class, to group endpoints
- `@ApiBearerAuth()` on controllers/routes that use `JwtAuthGuard`

Open `http://localhost:3001/docs`, click **Authorize**, paste an access token, and call endpoints from the browser.

**Concept:** an **API contract**. The Flutter app and the backend agree on the shape of requests and responses. Swagger is generated from the code, so it never goes out of date like a handwritten document does. (Later you can generate a Dart client from it.)

> Only expose `/docs` when `NODE_ENV !== 'production'`, or protect it. Public API docs help attackers too.

---

## Step 5: Seed script

```bash
npm i -D @faker-js/faker
```

Create `src/database/seed.ts`. The structure:

```ts
async function bootstrap() {
  // 1. Start Nest WITHOUT the HTTP server, so we can reuse modules, models, and config
  const app = await NestFactory.createApplicationContext(AppModule);
  const config = app.get(ConfigService);

  // 2. Safety: never run against production
  if (config.get('NODE_ENV') === 'production') {
    throw new Error('Refusing to seed in production');
  }

  // 3. Get the models
  const userModel = app.get<Model<User>>(getModelToken(User.name));
  // ... category, attribute, product, variant, movement models

  // 4. Wipe collections (dev only), in the right order: children first
  // 5. Create admin (+ a few normal users)
  // 6. Create attributes: Color, Size
  // 7. Create categories: ~8 parents, ~3 children each
  // 8. Create ~1,000 products, 1–4 variants each, with an inventory
  //    movement per variant for the initial stock
  // 9. Print a summary + the admin login

  await app.close();
}
```

Add the npm script:
```json
"seed": "ts-node -r tsconfig-paths/register src/database/seed.ts"
```

### Problems you will meet while writing it (this is the real learning)

1. **Password hashing is skipped.** `insertMany()` does **not** run your `pre('save')` hook in `user.schema.ts`, so the admin password would be saved as plain text and login would fail. → Create users with `userModel.create()` (runs `save` hooks) or through `UsersService.create()`.
   *Lesson: know which Mongoose operations trigger which middleware. This bites every team.*
2. **Slow inserts.** Creating 1,000 products one by one with `await` in a loop = thousands of round trips. → Build arrays in memory and use `insertMany` in **batches** (e.g. 500 at a time), with `{ ordered: false }`.
3. **Duplicate key errors.** Faker can generate the same product name twice → same `slug` / `sku` → `E11000 duplicate key`. → Add a counter suffix (`-${i}`) to make them unique.
4. **Relations need IDs first.** Variants need `product._id`, and products need `category._id`. → Insert parents first, keep the returned IDs, then build children.
5. **Data that doesn't match its own history.** If a variant has `stock: 20`, there must be an inventory movement that explains it (`type: initial/restock`, `quantity: 20`, `balanceAfter: 20`). Otherwise your ledger is wrong from day one.
6. **Running it twice.** Make it **idempotent**: wipe first, or use `upsert` for things like the admin. Running the seed twice must give the same result.

Use a fixed faker seed (`faker.seed(42)`) so everyone gets **the same data**. That way "product #12 shows the wrong price" means the same thing on every machine.

**Optional:** an env/flag for size: `SEED_PRODUCTS=100000 npm run seed`. You'll need 100k products in Phase 6 (performance).

---

## Step 6: Helper scripts + README

`package.json`:
```json
"db:up": "docker compose up -d",
"db:down": "docker compose down",
"db:reset": "docker compose down -v && docker compose up -d",
"seed": "ts-node -r tsconfig-paths/register src/database/seed.ts"
```

Replace the default Nest text in `README.md` with a short **Getting started**:
1. Requirements: Node 22+, Docker
2. `cp .env.example .env`
3. `npm install`
4. `npm run db:up`
5. `npm run seed`
6. `npm run start:dev` → API at `http://localhost:3001`, docs at `/docs`
7. Admin login: values from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`

Also update `docs/00-overview.md` (env table + new modules).

---

## Step 7: Git workflow for this phase

```bash
git checkout -b phase-0/dev-environment
```
Make **one small commit per step**, for example:
- `chore: add docker-compose with mongo replica set and redis`
- `feat(config): validate env vars at startup`
- `feat(docs): add swagger at /docs`
- `feat(db): add seed script`
- `docs: getting started in README`

Then open a PR into `main` and review your own diff before merging.

---

## Common errors and what they mean

| Error | Cause | Fix |
|---|---|---|
| `port is already allocated` | Something else uses that port (e.g. Homebrew Mongo on 27017) | Use a different host port, or stop the other service |
| `Server selection timed out` / `ECONNREFUSED 127.0.0.1:27018` | Container not running or not healthy yet | `docker compose ps`, `docker compose logs mongo` |
| `getaddrinfo ENOTFOUND <container-id>` | The replica set announced an address the Mac can't reach | `host` in `rs.initiate` must be `localhost:27018` |
| `Transaction numbers are only allowed on a replica set member` or `This MongoDB deployment does not support retryable writes` | `MONGO_URI` still points to the old standalone Mongo (newer `mongosh`/drivers show the second message) | Check the port and `?replicaSet=rs0` |
| `"JWT_ACCESS_SECRET" length must be at least 32` | Joi validation working as intended 🙂 | Use a longer secret |
| Admin login fails after seeding | Password inserted with `insertMany` → not hashed | Use `create()` / `UsersService` |
| `E11000 duplicate key error` while seeding | Non-unique slug/SKU | Add an index suffix |

---

## What actually happened when we built it (real problems)

1. **`npm i @nestjs/swagger` failed with `ERESOLVE`.** The latest Swagger (v12) needs `@nestjs/common@^12`, but this project runs Nest core **v11**. → Install the major version that matches your core: `npm i @nestjs/swagger@^11`.
   *Lesson: peer dependencies. Never "fix" this with `--force`. Match versions, or upgrade the whole framework on purpose.* (Note: some `@nestjs/*` packages here are already v12 while core is v11. Aligning them is a future chore.)
2. **`validationOptions: { abortEarly: false }` didn't compile.** `@nestjs/config` v12 switched to the [Standard Schema](https://standardschema.dev/) interface (works with Joi 18, Zod, Valibot…), so Joi-specific options can't go there anymore. → Set them on the schema itself: `Joi.object({...}).prefs({ abortEarly: false }).unknown(true)`.
   *Lesson: libraries change their APIs between major versions. Tutorials and docs go out of date, so read the type definitions in `node_modules`.*
3. **The seed printed nothing.** `createApplicationContext(AppModule, { logger: ['error', 'warn'] })` hides Nest's startup noise, **and** also hides our own `Logger.log()`. → The seed's progress lines use `console.log`.
4. **The seed was tested safely.** Before Docker was installed, we ran it against a throwaway database on the local Mongo: `MONGO_URI=mongodb://localhost:27017/ecommerce_phase0_test npm run seed`. Environment variables passed on the command line **override** `.env`. Never point a script that wipes data at a database you care about.

Results: 1,000 products / ~2,260 variants / ~2,240 movements in **~2 seconds** (batched `insertMany`). Admin password hashed ✅. Every variant's `stock` equals the sum of its movements ✅.

## Done checklist

- [ ] Docker installed, `docker compose up -d` → mongo + redis **healthy**
- [ ] Transaction test command prints ✅
- [ ] `.env.example` committed, `.env` not committed
- [ ] Removing a required env var stops the app at startup with a clear message
- [ ] `/docs` shows all endpoints grouped by tag, and "Authorize" works with a JWT
- [ ] `npm run seed` creates admin + categories + attributes + ~1,000 products, and running it twice gives the same result
- [ ] Admin from the seed can log in through Swagger
- [ ] README "Getting started" works on a fresh clone (try it in another folder!)
- [ ] PR opened and merged into `main`

## Concepts you should be able to explain after this phase

- What a replica set is, and why transactions need one
- Container vs image vs volume
- Why `.env` is never committed, and what `.env.example` is for
- What "fail fast" means for configuration
- What an API contract is, and why generated docs beat handwritten docs
- Which Mongoose operations run middleware (`save`, `create`) and which don't (`insertMany`, `updateMany`)
- Why seed data must be deterministic and idempotent
