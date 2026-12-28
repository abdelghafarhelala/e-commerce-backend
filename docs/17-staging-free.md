# Staging for free (Render + Atlas + Redis Cloud + R2 + Brevo)

How to put a **staging** copy of the API on the internet for $0. Staging is a rehearsal copy: same code and image as production, but test payments, its own database, and nobody's real money. The general runbook (deploy, roll back, what to check when something breaks) is in [16-production.md](./16-production.md).

You create the accounts and type every password and key yourself, into the services' own pages. Nothing secret goes into the code or into a chat.

**No card? Use Railway instead of Render.** Render may ask for a payment card (a temporary $1 check), even for its free plan. Follow steps 1 to 5 the same way, then [Railway instead of Render](#railway-instead-of-render-no-card) in place of step 6.

## The plan in one picture

```
 phone / Postman
       │  https://ecommerce-staging.onrender.com/v1/...
       ▼
 Render (free web service: API + queue worker in ONE process)
   ├── MongoDB Atlas (free cluster)   ← the data
   ├── Redis Cloud (free, 30 MB)      ← queues, cache, rate limits
   ├── Cloudflare R2 (free, 10 GB)    ← product images
   └── Brevo (free, 300 emails/day)   ← verification and reset emails
```

## What "free" costs you

| Limit | What it means here |
|---|---|
| Render sleeps after 15 minutes with no visitors | The next request waits about **80 seconds** (measured: the app starts on a tenth of a CPU). Scheduled jobs (daily report, payment checks) don't run while it sleeps. |
| One service only | The API and the queue worker run in one process (`APP_ROLE=all`). Separate services would need about 2 × 14 Redis connections; the free Redis allows 30. |
| 512 MB of memory | Measured: about 110 MB at rest, 180 MB at most while converting a 4000×3000 photo. |
| No "before deploy" step on the free plan | The app runs the pending migrations itself when it starts (`MIGRATE_ON_START=true`), before it serves any request or runs any job. |
| Email ports 25, 465, 587 are blocked on Render's free plan | We send through Brevo's port **2525**, which is allowed. |
| Free Redis may be deleted after a few weeks without use | Harmless for staging: create it again and change `REDIS_URL`. |

Measured on the Mac with the same image, a 512 MB limit and 0.1 CPU (Phase 11): start in 79 s (migrations included), graceful stop in 7 s with exit code 0.

## Before you start

- The code that Render deploys is `master` on GitHub. CI must be green: Render deploys a commit only after its checks pass.
- On your Mac: Docker running (`npm run db:up`), because the seed in step 7 starts the app locally.
- A notes file **on your Mac, outside the project** (or your password manager) to collect the values below. Never commit it.

## 1. MongoDB Atlas (the database)

1. Sign up at mongodb.com/atlas. Create a project, for example `ecommerce`.
2. **Create a cluster** → **Free** (it may say M0). Provider **AWS**, region **Frankfurt (eu-central-1)**: the same city as the Render service, so each query travels less. Name: `staging`.
3. **Database Access** → **Add new database user** → username `ecommerce-staging`, **Autogenerate secure password** (letters and digits only, so it needs no escaping in a URL). Role: **Read and write to any database**. Save the password in your notes.
4. **Network Access** → **Add IP address** → **Allow access from anywhere** (`0.0.0.0/0`).
   *Why:* Render's free plan has no fixed address to allow. The long random password is what protects the database.
5. **Connect** → **Drivers** → copy the address. It looks like:
   `mongodb+srv://ecommerce-staging:<password>@staging.xxxxx.mongodb.net/?retryWrites=true&w=majority&appName=staging`
6. Put your password in place of `<password>`, and the database name **before the `?`**:
   `mongodb+srv://ecommerce-staging:PASSWORD@staging.xxxxx.mongodb.net/ecommerce_staging?retryWrites=true&w=majority&appName=staging`

→ This is **`MONGO_URI`**.

## 2. Redis Cloud (queues, cache, rate limits)

1. Sign up at redis.io (Redis Cloud). Create a **free** database (30 MB), cloud **AWS**, region **eu-central-1** (Frankfurt).
2. Open the database → **Configuration** → **Edit**: set **Data eviction policy** to **noeviction**. Save.
   *Why:* when memory is full, other policies silently delete keys. Our queue jobs live in Redis: a deleted job is a lost email or a lost payment check. With `noeviction`, Redis refuses new writes instead, and the app shows an error you can see.
3. Copy the **public endpoint** (`redis-12345.c1.eu-central-1-1.ec2.redns.redis-cloud.com:12345`) and the **default user's password** (Security section).
4. Build the address: `redis://default:PASSWORD@ENDPOINT`. For example:
   `redis://default:Ab12Cd34...@redis-12345.c1.eu-central-1-1.ec2.redns.redis-cloud.com:12345`

→ This is **`REDIS_URL`**.

## 3. Cloudflare R2 (product images)

1. Sign up at cloudflare.com. In the dashboard, open **R2 Object Storage**. Cloudflare may ask for a payment method before the first bucket; the free allowance (10 GB) costs nothing.
2. **Create bucket**: name **`ecommerce-staging`**, location **Automatic** (or Europe).
3. Bucket → **Settings** → **Public access** → **R2.dev subdomain** → **Allow**. Copy the address, `https://pub-xxxxxxxx.r2.dev`.
   → This is **`STORAGE_PUBLIC_URL`**.
4. Bucket → **Settings** → **Object lifecycle rules** → **Add rule**: name `expire-incoming`, prefix **`incoming/`**, delete objects **1 day** after upload.
   *Why:* the same rule as MinIO on your Mac. Uploads that were never completed, and originals left by a crashed job, disappear on their own.
5. R2 overview → **Manage API tokens** (or **API** → **Manage API tokens**) → **Create API token**: permission **Object Read & Write**, **only the bucket `ecommerce-staging`**. Copy the three values it shows **once**:
   - **Access Key ID** → **`STORAGE_ACCESS_KEY`**
   - **Secret Access Key** → **`STORAGE_SECRET_KEY`**
   - the S3 endpoint, `https://<account id>.r2.cloudflarestorage.com` → **`STORAGE_ENDPOINT`**
6. **Only when the dashboard uses staging** (phones and scripts don't need it): R2 overview → your bucket → **Settings** → **CORS Policy** → **Add CORS policy** → **JSON** tab. Paste this, then **Save**:

   ```json
   [
     {
       "AllowedOrigins": ["http://localhost:5173"],
       "AllowedMethods": ["PUT"],
       "AllowedHeaders": ["Content-Type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   *Why:* the dashboard sends photos from the browser straight to R2, which is another address. A browser allows that only if R2 says yes to this exact site. Write the address with no `/` at the end, and never `*` (every site). The dashboard online has its own address: add it, `"AllowedOrigins": ["http://localhost:5173", "https://kids-store-dashboard.<your account>.workers.dev"]`. It can take up to 30 seconds to work.

**One difference from your Mac:** MinIO lets anyone read only `images/` (checked pictures). An R2.dev address makes the whole bucket readable to anyone who knows a file's exact name. Nobody can list the files, and `incoming/` files are deleted after a day, so it's acceptable for staging. For production, put a custom domain (and a rule that serves only `images/`) in front of it.

## 4. Brevo (emails)

1. Sign up at brevo.com (free plan: 300 emails a day).
2. **Senders, domains & dedicated IPs** → **Senders** → **Add a sender**: the address the emails come from (one of yours). Brevo sends it a link: click it.
   → **`EMAIL_FROM`**: `Shop Staging <that address>`
3. **SMTP & API** → **SMTP** tab → **Generate a new SMTP key**. Copy the key, and the **Login** shown on the same page (it looks like an email address, for example `8a1b2c001@smtp-brevo.com`).
4. Build the address. Inside a URL the `@` of the login must be written **`%40`**, and the port is **2525** (Render's free plan blocks 587):
   `smtp://8a1b2c001%40smtp-brevo.com:YOUR_SMTP_KEY@smtp-relay.brevo.com:2525`

→ This is **`SMTP_URL`**.

**On Railway, use Brevo's web API instead.** Railway's free plans block SMTP on every port. In **SMTP & API** → **API keys** → **Generate a new API key**, copy the key (`xkeysib-...`; the SMTP key starts with `xsmtpsib-` and doesn't work here).

→ This is **`BREVO_API_KEY`**, used with `EMAIL_TRANSPORT=brevo`. `SMTP_URL` isn't needed then.

## 5. Paymob (payments in test mode)

Staging refuses live keys (`APP_ENV=staging`): only test payments.

1. In the Paymob dashboard, put the switch at the top on **Test**.
2. **Settings** → **API Keys**. Press **View** next to each, and copy:
   - the secret key (`egy_sk_test_...`) → **`PAYMOB_SECRET_KEY`**
   - the public key (`egy_pk_test_...`) → **`PAYMOB_PUBLIC_KEY`**
   - the API key (long) → **`PAYMOB_API_KEY`**
   - the HMAC secret → **`PAYMOB_HMAC_SECRET`**
3. **Settings** → **Payment Integrations**: the number in the **Integration ID** column, of the cards row → **`PAYMOB_CARD_INTEGRATION_ID`**, and of the mobile wallets row → **`PAYMOB_WALLET_INTEGRATION_ID`**.
4. Click each of the two numbers, set its **Webhook URL** to
   `https://ecommerce-staging.onrender.com/payments/webhooks/paymob`
   (no `/v1`: webhook addresses never move), and save.

If Render gives your service a different address (step 6.4), change the two webhook addresses too.

The website offers cards and wallets only with `CARD_PAYMENTS=true` ([19-ads.md](./19-ads.md), section 4). Without it the shop is cash only, also when the keys are right.

## 6. Render (the app)

1. Sign up at render.com **with GitHub**, and allow it to read the repository `e-commerce-backend`.
2. **New** → **Blueprint** → choose the repository, branch **`master`**. Render reads [`render.yaml`](../render.yaml) and shows one service, `ecommerce-staging` (free, Frankfurt, Docker).
3. Render asks for every value marked `sync: false`. Paste the values from your notes:

   | Setting | Value |
   |---|---|
   | `MONGO_URI` | step 1 |
   | `REDIS_URL` | step 2 |
   | `STORAGE_ENDPOINT`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_PUBLIC_URL` | step 3 |
   | `SMTP_URL`, `EMAIL_FROM` | step 4 |
   | the six `PAYMOB_...` values | step 5 |
   | `APP_PUBLIC_URL`, `CORS_ORIGINS` | `https://ecommerce-staging.onrender.com` |
   | `PASSWORD_RESET_URL` | `https://kids-store-website.abdelghafarhelala.workers.dev/reset-password` |
   | `EMAIL_VERIFY_URL` | `https://kids-store-website.abdelghafarhelala.workers.dev/verify-email` |
   | `PAYMENT_RETURN_URL` | `https://kids-store-website.abdelghafarhelala.workers.dev/order` |

   `JWT_ACCESS_SECRET` and `QUEUE_DASHBOARD_PASSWORD` are created by Render: you never type them. The last three are pages of the website: the links in our emails open the first two, and the payment company sends the customer back to the third.
4. **Apply**. The first deploy builds the image (a few minutes) and starts it. On the service's page, check its address. If it isn't exactly `https://ecommerce-staging.onrender.com` (Render adds letters when a name is taken), go to **Environment**, fix the three values that contain it, and save: Render redeploys.
5. **Logs** tab: you should see `9 migration(s) ran on start`, then `Nest application successfully started`. Render marks the deploy **Live** once `/health/ready` answers 200.

Values marked `sync: false` are asked only on this first creation. To change one later, or to add a new one (for example `SENTRY_DSN`), use the service's **Environment** page.

### Railway instead of Render (no card)

On Railway you type every setting yourself, including the ones Render takes from `render.yaml`.

1. Sign up at railway.com **with GitHub** → **New Project** → the repository. The first deploy fails: it has no settings yet.
2. Service → **Settings**: **Networking** → **Generate Domain**; region **EU West (Amsterdam)**, 1 replica; **Healthcheck Path** `/health/ready`.
   *Why the region:* the default is California. MongoDB in Frankfurt then answered in 146 ms; from Amsterdam it takes about 10 ms.
3. **Variables** → **Raw Editor**. The fixed ones:

   ```
   NODE_ENV=production
   APP_ENV=staging
   APP_ROLE=all
   TRUST_PROXY=2
   MIGRATE_ON_START=true
   NODE_OPTIONS=--max-old-space-size=320
   STORAGE_REGION=auto
   STORAGE_BUCKET=ecommerce-staging
   PAYMENT_PROVIDER=paymob
   EMAIL_TRANSPORT=brevo
   ```

   Then the values from your notes, as in the table above, with your Railway address in place of the `onrender.com` one, and `BREVO_API_KEY` in place of `SMTP_URL`. Render would have created two more; make each with `openssl rand -hex 32`: `JWT_ACCESS_SECRET` and `QUEUE_DASHBOARD_PASSWORD`.
4. **Deploy**, and check the logs as in step 6.5. Put the new address in Paymob's two webhook addresses too.

5. **When the dashboard is online:** add `WEB_PROXY_SECRET` (make it with `openssl rand -hex 32`). Put the same value in Cloudflare as `PROXY_SECRET`. `TRUST_PROXY` stays as it is. *Why:* [frontend-1-dashboard.md](./frontend-1-dashboard.md), Step 9.

**Is `TRUST_PROXY` right?** Railway passes a request through two machines of its own, so it is `2` (measured in December 2026; `1` counted Railway's machines, not people). A host can change this, so measure it. Run this a few times:

   ```bash
   curl -s -o /dev/null -w "%header{x-ratelimit-remaining}\n" "https://YOUR-ADDRESS/v1/store/products?limit=1"
   ```

   - It goes down by one each time (299, 298, 297): right.
   - It jumps (299, 298, 299): the number is too low.
   - Add `-H "X-Forwarded-For: 203.0.113.1"`, with another last number each time. If it starts at 299 again and again, the number is too high: anybody can make up an address.

**Limits:** the trial is $5 or 30 days, then the Free plan. The app talks to Redis all the time, so it never sleeps; if the month's credit runs out, it stops until the next month.

## 7. Sample data (once)

The staging database is empty. Fill it **once**, from your Mac:

1. Copy [`staging-seed.env.example`](../staging-seed.env.example) to **`.env.staging`** (never committed: `.gitignore` already covers it). Fill in `MONGO_URI`, the five `STORAGE_*` values (the same as on Render), and an admin email and a long password of yours (`SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`).
2. With Docker running (`npm run db:up`):

   ```bash
   npm run seed:staging
   ```

   It prints `Wiping database "ecommerce_staging"...` and then what it created: 200 products, 20 sample pictures uploaded to R2, and your admin.

Since the ads step it refuses a database that has orders, or products and accounts it didn't make.

⚠️ The seed **deletes** the products, users and categories of the database `MONGO_URI` points to. Never run it again once people use staging.

## 8. Check that it works

Wake it up first (the first request may take 80 seconds), then:

| Check | Expected |
|---|---|
| `GET https://ecommerce-staging.onrender.com/health/ready` | 200, with `mongodb` and `redis` up |
| `GET /v1/store/products` | Products, with image links on `pub-....r2.dev` that open |
| `POST /v1/auth/login` with your admin | 200 and tokens |
| `POST /v1/auth/register` with your own email | 201, and a "Confirm your email" email arrives (Brevo → **Transactional** → **Logs** shows it) |
| An image upload as admin (`POST /v1/admin/uploads`, the `PUT`, then `.../complete`) | Status `ready` after about 20 to 30 seconds |
| A checkout paid with Paymob's **test** card | The order becomes paid; Render's logs show the webhook `POST /payments/webhooks/paymob 200` |
| `GET /docs` | 404: API docs are never public in production mode |

## When something goes wrong

| You see | Check |
|---|---|
| The deploy fails at once, logs say `Config validation error` | The message names the setting. Fix it in **Environment**. |
| `/health/ready` says `mongodb` down | Atlas **Network Access** has `0.0.0.0/0`; the password in `MONGO_URI` is right. |
| `redis` down, or `max number of clients reached` | `REDIS_URL`; only one copy runs (the free Redis allows 30 connections; one copy uses 14). |
| Emails never arrive (Render) | `SMTP_URL` uses port **2525** and `%40`; the sender in `EMAIL_FROM` is verified in Brevo. |
| Emails never arrive (Railway) | `EMAIL_TRANSPORT=brevo`. Logs say `brevo answered 401`: the key is wrong, or Brevo refuses the server's IP address (Brevo → **Security** → **Authorized IPs**). |
| The seed or an upload fails with `401` and a web page titled "Unauthorized" | `STORAGE_ENDPOINT` is the `pub-....r2.dev` address. It must end in `.r2.cloudflarestorage.com`, with no bucket name after it. |
| The dashboard says "We couldn't reach the photo storage", and the browser's console says `blocked by CORS policy` | The bucket's CORS rule (part 3, step 6) has the exact address in the browser's address bar, with no `/` at the end. |
| Image links give 403/404 | The bucket's R2.dev access is allowed, and `STORAGE_PUBLIC_URL` is that address (no `/` at the end). |
| Payments stay pending | The Webhook URL of both Paymob integrations is `.../payments/webhooks/paymob` (no `/v1`), and `PAYMOB_HMAC_SECRET` is the HMAC secret. |
| The service is "Suspended" | The 750 free hours ran out (only possible with a second free service in the same workspace). |
