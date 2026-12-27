// Runs before every e2e test file (jest "setupFiles").
// Real environment variables win over .env (dotenv never overrides them),
// so tests always use their own `_test` databases.
import { testWorld } from './utils/test-world';

// Phase 10, Step 4: one database and Redis prefix per Jest worker, so test
// files can run in parallel.
const world = testWorld(process.env.JEST_WORKER_ID);
process.env.NODE_ENV = 'test';
// Phase 11: no log lines in test output, unless asked for
// (LOG_LEVEL=info npm run test:e2e -- <file>).
process.env.LOG_LEVEL ??= 'silent';
// monitorCommands: the driver announces every command it sends, so
// countQueries (test/utils/query-plans.ts) can count them exactly.
process.env.MONGO_URI = `mongodb://localhost:27018/${world.database}?replicaSet=rs0&monitorCommands=true`;
// Cron jobs off: tests call the jobs directly, with a moved clock.
process.env.JOBS_ENABLED = 'false';
// Tests never call a real payment provider, whatever the developer's .env says.
process.env.PAYMENT_PROVIDER = 'fake';
// Queues: Redis database 15 with its own prefix (dev data is never touched),
// emails kept in memory, API + worker in the test process, fast retries.
process.env.REDIS_URL = 'redis://localhost:6379/15';
process.env.QUEUE_PREFIX = world.redisPrefix;
process.env.EMAIL_TRANSPORT = 'fake';
process.env.APP_ROLE = 'all';
// Access tokens as in production (Phase 8, decision 4), whatever .env says.
process.env.JWT_ACCESS_EXPIRES = '15m';
process.env.JOB_BACKOFF_MS = '10';
process.env.ADMIN_ALERT_EMAILS = 'alerts@shop.test';
// Never a real bot, whatever .env says.
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_CHAT_ID = '';
process.env.DASHBOARD_URL = 'https://admin.shop.test/';
// Most tests pay by card; test/cash-only.e2e-spec.ts turns it off.
process.env.CARD_PAYMENTS = 'true';
// Addresses the tests check, whatever .env says (it may hold staging's).
process.env.CORS_ORIGINS = 'http://localhost,https://admin.example.com';
process.env.APP_PUBLIC_URL = 'http://localhost:3001';
process.env.PASSWORD_RESET_URL = 'http://localhost:3000/reset-password';
process.env.PAYMENT_RETURN_URL = 'http://localhost:3000/order';
process.env.EMAIL_VERIFY_URL = 'http://localhost:3000/verify-email';
// Never the real Google: test/google-login.e2e-spec.ts answers for it.
process.env.GOOGLE_CLIENT_ID = 'shop.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'a-pretend-secret';
delete process.env.QUEUE_DASHBOARD_PASSWORD;
// Files (Phase 7): the local MinIO, but always the test bucket, whatever .env says.
// test/utils/test-app.ts refuses any bucket that doesn't end in "-test".
process.env.STORAGE_ENDPOINT = 'http://localhost:9000';
process.env.STORAGE_REGION = 'us-east-1';
process.env.STORAGE_BUCKET = 'ecommerce-test';
process.env.STORAGE_ACCESS_KEY = 'minioadmin';
process.env.STORAGE_SECRET_KEY = 'minioadmin';
process.env.STORAGE_PUBLIC_URL = 'http://localhost:9000/ecommerce-test';
process.env.UPLOAD_MAX_BYTES = String(10 * 1024 * 1024);
