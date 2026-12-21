# Staging for free (Render + Atlas + Redis Cloud + R2 + Brevo)

How to put a **staging** copy of the API on the internet for $0. Staging is a rehearsal copy: same code and image as production, but test payments, its own database, and nobody's real money. The general runbook (deploy, roll back, what to check when something breaks) is in [16-production.md](./16-production.md).

You create the accounts and type every password and key yourself, into the services' own pages. Nothing secret goes into the code or into a chat.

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

**One difference from your Mac:** MinIO lets anyone read only `images/` (checked pictures). An R2.dev address makes the whole bucket readable to anyone who knows a file's exact name. Nobody can list the files, and `incoming/` files are deleted after a day, so it's acceptable for staging. For production, put a custom domain (and a rule that serves only `images/`) in front of it.

## 4. Brevo (emails)

1. Sign up at brevo.com (free plan: 300 emails a day).
2. **Senders, domains & dedicated IPs** → **Senders** → **Add a sender**: the address the emails come from (one of yours). Brevo sends it a link: click it.
   → **`EMAIL_FROM`**: `Shop Staging <that address>`
3. **SMTP & API** → **SMTP** tab → **Generate a new SMTP key**. Copy the key, and the **Login** shown on the same page (it looks like an email address, for example `8a1b2c001@smtp-brevo.com`).
4. Build the address. Inside a URL the `@` of the login must be written **`%40`**, and the port is **2525** (Render's free plan blocks 587):
   `smtp://8a1b2c001%40smtp-brevo.com:YOUR_SMTP_KEY@smtp-relay.brevo.com:2525`

→ This is **`SMTP_URL`**.

## 5. XPay (payments in test mode)

Staging refuses live keys (`APP_ENV=staging`): only test payments.

1. In the XPay dashboard, in **test mode**: **Developers** → **API keys** → the secret key **`sk_test_...`** (or a restricted `rk_test_...`).
   → **`XPAY_SECRET_KEY`**
2. **Developers** → **Webhooks** → add an endpoint:
   `https://ecommerce-staging.onrender.com/payments/webhooks/xpay`
   (no `/v1`: webhook addresses never move). Copy its signing secret, **`whsec_...`**.
   → **`XPAY_WEBHOOK_SECRET`**

If Render gives your service a different address (step 6.4), change the webhook endpoint too.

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
   | `XPAY_SECRET_KEY`, `XPAY_WEBHOOK_SECRET` | step 5 |
   | `APP_PUBLIC_URL`, `CORS_ORIGINS` | `https://ecommerce-staging.onrender.com` |
   | `PASSWORD_RESET_URL` | `https://ecommerce-staging.onrender.com/reset-password` |
   | `EMAIL_VERIFY_URL` | `https://ecommerce-staging.onrender.com/verify-email` |

   `JWT_ACCESS_SECRET` and `QUEUE_DASHBOARD_PASSWORD` are created by Render: you never type them. The two `..._URL` pages don't exist yet (no website or app link). The emails still arrive, and you can use the `token=` from the link with the API.
4. **Apply**. The first deploy builds the image (a few minutes) and starts it. On the service's page, check its address. If it isn't exactly `https://ecommerce-staging.onrender.com` (Render adds letters when a name is taken), go to **Environment**, fix the five values that contain it, and save: Render redeploys.
5. **Logs** tab: you should see `9 migration(s) ran on start`, then `Nest application successfully started`. Render marks the deploy **Live** once `/health/ready` answers 200.

Values marked `sync: false` are asked only on this first creation. To change one later, or to add a new one (for example `SENTRY_DSN`), use the service's **Environment** page.

## 7. Sample data (once)

The staging database is empty. Fill it **once**, from your Mac:

1. Copy [`staging-seed.env.example`](../staging-seed.env.example) to **`.env.staging`** (never committed: `.gitignore` already covers it). Fill in `MONGO_URI`, the five `STORAGE_*` values (the same as on Render), and an admin email and a long password of yours (`SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`).
2. With Docker running (`npm run db:up`):

   ```bash
   npm run seed:staging
   ```

   It prints `Wiping database "ecommerce_staging"...` and then what it created: 200 products, 20 sample pictures uploaded to R2, and your admin.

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
| A checkout paid with XPay's **test** card | The order becomes paid; Render's logs show the webhook `POST /payments/webhooks/xpay 200` |
| `GET /docs` | 404: API docs are never public in production mode |

## When something goes wrong

| You see | Check |
|---|---|
| The deploy fails at once, logs say `Config validation error` | The message names the setting. Fix it in **Environment**. |
| `/health/ready` says `mongodb` down | Atlas **Network Access** has `0.0.0.0/0`; the password in `MONGO_URI` is right. |
| `redis` down, or `max number of clients reached` | `REDIS_URL`; only one copy runs (the free Redis allows 30 connections; one copy uses 14). |
| Emails never arrive | `SMTP_URL` uses port **2525** and `%40`; the sender in `EMAIL_FROM` is verified in Brevo. |
| Image links give 403/404 | The bucket's R2.dev access is allowed, and `STORAGE_PUBLIC_URL` is that address (no `/` at the end). |
| Payments stay pending | The XPay webhook address is `.../payments/webhooks/xpay` (no `/v1`), and its secret is `XPAY_WEBHOOK_SECRET`. |
| The service is "Suspended" | The 750 free hours ran out (only possible with a second free service in the same workspace). |
