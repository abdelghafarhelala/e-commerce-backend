import Joi from 'joi';

/** Access tokens never live longer than this (see JWT_ACCESS_EXPIRES). */
export const MAX_ACCESS_TOKEN_SECONDS = 60 * 60;

/** "30s", "15m", "1h" -> seconds. null for anything else. */
export function durationSeconds(value: string): number | null {
  const match = /^(\d+)(s|m|h)$/.exec(value);
  if (!match) {
    return null;
  }
  const unit = { s: 1, m: 60, h: 3600 }[match[2] as 's' | 'm' | 'h'];
  return Number(match[1]) * unit;
}

/**
 * Production refuses secrets copied from .env.example: they're public (this
 * repo), so they protect nothing. Their sign is "change-me" in the value.
 */
function notAnExampleInProduction(schema: Joi.StringSchema) {
  return schema.when('NODE_ENV', {
    is: 'production',
    then: Joi.string()
      .pattern(/change-me/i, { invert: true })
      .messages({
        'string.pattern.invert.base':
          '{{#label}} is the example from .env.example: set a real secret',
      }),
  });
}

/** Required only when PAYMENT_PROVIDER=xpay. */
function xpayKeys() {
  const whenXPay = (schema: Joi.Schema) =>
    schema.when('PAYMENT_PROVIDER', {
      is: 'xpay',
      then: Joi.required(),
      otherwise: Joi.optional(),
    });
  return {
    // sk_test_... / rk_test_... (server only). The pk_ key isn't needed:
    // customers pay on XPay's hosted page.
    // Phase 11: staging takes test-mode keys only (no real money), and
    // production live keys only (a test key collects nothing).
    XPAY_SECRET_KEY: whenXPay(
      Joi.string()
        .pattern(/^(sk|rk)_(test|live)_/)
        .when('APP_ENV', [
          {
            is: 'staging',
            then: Joi.string()
              .pattern(/^(sk|rk)_test_/)
              .messages({
                'string.pattern.base':
                  '{{#label}} must be a test-mode key (sk_test_...) on staging',
              }),
          },
          {
            is: 'production',
            then: Joi.string()
              .pattern(/^(sk|rk)_live_/)
              .messages({
                'string.pattern.base':
                  '{{#label}} must be a live key (sk_live_...) in production',
              }),
          },
        ]),
    ),
    // whsec_... of the webhook endpoint (Developers > Webhooks).
    XPAY_WEBHOOK_SECRET: whenXPay(Joi.string().pattern(/^whsec_/)),
    XPAY_BASE_URL: Joi.string().uri().default('https://api.xpay.app'),
    // What XPay's page offers, with commas. Each must be on in XPay's own
    // settings too. No valu: XPay can't send that money back.
    XPAY_PAYMENT_METHODS: Joi.string()
      .pattern(/^(card|fawry|apple_pay)(,(card|fawry|apple_pay))*$/)
      .default('card,fawry'),
  };
}

/** Required only when PAYMENT_PROVIDER=paymob (tests/CI run without them). */
function paymobKeys() {
  const whenPaymob = (schema: Joi.Schema) =>
    schema.when('PAYMENT_PROVIDER', {
      is: 'paymob',
      then: Joi.required(),
      otherwise: Joi.optional(),
    });
  // egy_sk_test_..., egy_pk_live_...: like XPay's, staging takes only test
  // keys and production only live ones.
  const key = (kind: 'sk' | 'pk') => {
    const of = (mode: string) =>
      Joi.string()
        .pattern(new RegExp(`(^|_)${kind}_${mode}_`))
        .messages({
          'string.pattern.base': `{{#label}} must look like egy_${kind}_${mode}_...`,
        });
    return of('(test|live)').when('APP_ENV', [
      { is: 'staging', then: of('test') },
      { is: 'production', then: of('live') },
    ]);
  };
  return {
    PAYMOB_SECRET_KEY: whenPaymob(key('sk')),
    PAYMOB_PUBLIC_KEY: whenPaymob(key('pk')),
    PAYMOB_HMAC_SECRET: whenPaymob(Joi.string()),
    // Not the secret key: an older, longer one, for asking "did she pay?".
    PAYMOB_API_KEY: whenPaymob(Joi.string()),
    // Settings > Payment Integrations: one number for each way to pay.
    PAYMOB_CARD_INTEGRATION_ID: whenPaymob(Joi.number().integer()),
    // Empty: cards only.
    PAYMOB_WALLET_INTEGRATION_ID: Joi.number().integer().empty(''),
    PAYMOB_BASE_URL: Joi.string().uri().default('https://accept.paymob.com'),
  };
}

/**
 * File storage (Phase 7). Every default works with the local MinIO from
 * docker-compose, so development needs nothing in .env. The same settings
 * point at Amazon S3 or Cloudflare R2 in production.
 */
function storageKeys() {
  // minioadmin is the local MinIO login: fine on a laptop, never in production.
  const localDefault = (value: string) =>
    Joi.string().when('NODE_ENV', {
      is: 'production',
      // Set, and not the local login itself (Phase 8, Step 8).
      then: Joi.required().invalid(value).messages({
        'any.invalid': '{{#label}} can not be the local default in production',
      }),
      otherwise: Joi.optional().default(value),
    });
  return {
    // Where the S3 API is. Empty = real Amazon S3 (the SDK knows its address).
    STORAGE_ENDPOINT: Joi.string()
      .uri({ scheme: ['http', 'https'] })
      .allow('')
      .default('http://localhost:9000'),
    // S3 needs a region even with MinIO (any value works there). R2: "auto".
    STORAGE_REGION: Joi.string().default('us-east-1'),
    // S3's own naming rules: 3-63 chars, lowercase letters, digits, - and .
    STORAGE_BUCKET: Joi.string()
      .pattern(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
      .default('ecommerce'),
    STORAGE_ACCESS_KEY: localDefault('minioadmin'),
    STORAGE_SECRET_KEY: localDefault('minioadmin'),
    // The start of every public file link (later: the CDN's address).
    STORAGE_PUBLIC_URL: Joi.string()
      .uri({ scheme: ['http', 'https'] })
      .default('http://localhost:9000/ecommerce'),
    // The biggest upload we accept: 10 MB.
    UPLOAD_MAX_BYTES: Joi.number()
      .integer()
      .min(1)
      .default(10 * 1024 * 1024),
  };
}

/**
 * Validated at startup by ConfigModule. If anything is missing or invalid,
 * the app refuses to start and lists every problem (fail fast).
 * Keep in sync with `.env.example`.
 */
export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  // Phase 11, Step 8: which copy this is. Staging and production run the
  // SAME image and the production build (NODE_ENV=production); APP_ENV
  // tells them apart (payment keys, Sentry, logs).
  APP_ENV: Joi.string().when('NODE_ENV', [
    {
      is: 'production',
      then: Joi.valid('staging', 'production').default('production'),
    },
    {
      is: 'test',
      then: Joi.valid('test').default('test'),
      otherwise: Joi.valid('development').default('development').messages({
        'any.only':
          '{{#label}} staging and production need NODE_ENV=production',
      }),
    },
  ]),
  PORT: Joi.number().port().default(3001),
  // Phase 11: logs. "info" in production; tests default to "silent"
  // (LOG_LEVEL=info npm run test:e2e -- <file> to see them).
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent')
    .default('info'),
  // Phase 11, Step 4: on SIGTERM, say "not ready" and keep answering this
  // long (requests already on their way still arrive), then close...
  SHUTDOWN_DRAIN_MS: Joi.number()
    .integer()
    .min(0)
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.number().default(5000),
      otherwise: Joi.number().default(0),
    }),
  // ...and give up after this long (the platform kills us soon after:
  // Docker after 10 s by default, so its stop timeout must be raised).
  SHUTDOWN_TIMEOUT_MS: Joi.number().integer().min(1000).default(25_000),
  // Phase 11, Step 2: crash reports. Empty: Sentry is off.
  SENTRY_DSN: Joi.string().uri().allow('').optional(),
  // "staging" or "production": which copy a crash came from.
  SENTRY_ENVIRONMENT: Joi.string().allow('').optional(),
  // The version (for example the Git commit), set by the deploy.
  SENTRY_RELEASE: Joi.string().allow('').optional(),
  // "pretty": readable lines for a person at a terminal; "json": for servers.
  LOG_FORMAT: Joi.string()
    .valid('json', 'pretty')
    .when('NODE_ENV', {
      is: 'development',
      then: Joi.string().default('pretty'),
      otherwise: Joi.string().default('json'),
    }),

  MONGO_URI: Joi.string()
    .uri({ scheme: ['mongodb', 'mongodb+srv'] })
    .required(),
  REDIS_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .required(),

  // Comma-separated browser origins allowed to call the API with credentials.
  // Outside production, any http://localhost:<port> is also allowed.
  CORS_ORIGINS: Joi.string().required(),
  // How many proxies (load balancers) stand in front of the app. Only then is
  // the client IP read from X-Forwarded-For (it's set by the LAST proxy).
  // 0 = no proxy: the header is ignored, since anybody can fake it.
  TRUST_PROXY: Joi.number().integer().min(0).default(0),
  // Shared with our own web sites (the same value as PROXY_SECRET there): they
  // pass requests on, and say whose they are. Unset: nobody is believed.
  WEB_PROXY_SECRET: Joi.string().min(32).optional(),

  // Signs access tokens. In production, never the example from .env.example.
  JWT_ACCESS_SECRET: notAnExampleInProduction(Joi.string().min(32).required()),
  // Key rotation (Phase 8, Step 8): the OLD secret, still accepted (not used
  // to sign) for one token lifetime after a change. Then remove it.
  JWT_ACCESS_SECRET_PREVIOUS: Joi.string()
    .min(32)
    .invalid(Joi.ref('JWT_ACCESS_SECRET'))
    .optional()
    .messages({
      'any.invalid': '{{#label}} must not be the same as JWT_ACCESS_SECRET',
    }),
  // How long an access token lives: 30s, 15m, 1h... at most 1 hour (Phase 8,
  // decision 4). A token can't be taken back before it ends, except by the
  // "valid after" check; Redis keeps those dates for MAX_ACCESS_TOKEN_SECONDS.
  JWT_ACCESS_EXPIRES: Joi.string()
    .default('15m')
    .custom((value: string) => {
      const seconds = durationSeconds(value);
      if (seconds === null || seconds > MAX_ACCESS_TOKEN_SECONDS) {
        throw new Error('too long');
      }
      return value;
    })
    .messages({
      'any.custom':
        '{{#label}} must be like 30s, 15m or 1h, and at most 1 hour',
    }),
  // Refresh tokens are random strings stored as sessions (not JWTs),
  // so they need a lifetime but no signing secret.
  REFRESH_TOKEN_TTL_DAYS: Joi.number().integer().min(1).default(30),

  // Delivery, integers in minor units (piasters). Only until an admin saves
  // prices in the dashboard (/admin/delivery).
  SHIPPING_FEE: Joi.number().integer().min(0).default(5000),
  FREE_SHIPPING_THRESHOLD: Joi.number().integer().min(0).default(100000),

  // Paying online (card, Fawry). Off: only cash on delivery, and the website
  // says nothing about cards. Turn it on when real money can arrive.
  CARD_PAYMENTS: Joi.boolean().default(false),

  // Payments (Phase 4). Tests and CI use the fake provider: no secrets.
  // The fake provider's webhook secret is in this repo: in production,
  // anyone could mark an order "paid". So production must name a real one.
  PAYMENT_PROVIDER: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.valid('paymob', 'xpay').required().messages({
      'any.only':
        '{{#label}} must be paymob or xpay in production, never "fake"',
      'any.required': '{{#label}} must be paymob or xpay in production',
    }),
    otherwise: Joi.valid('fake', 'paymob', 'xpay').default('fake'),
  }),
  // Unpaid card orders give their stock back after this many minutes.
  // It must be LONGER than the provider's payment page lives, or customers
  // can pay for orders we already released. XPay pages live >= 30 min, so
  // with xpay: at least 31 (the page closes 1 minute before we release).
  PAYMENT_DEADLINE_MINUTES: Joi.number()
    .integer()
    .when('PAYMENT_PROVIDER', {
      is: 'xpay',
      then: Joi.number().min(31).default(31),
      otherwise: Joi.number().min(1).default(15),
    }),
  // She pays later with a number (Fawry): the order waits until the number
  // ends, and never longer than this after she ordered.
  PAYMENT_VOUCHER_HOURS: Joi.number().integer().min(1).max(72).default(24),
  // Payments still "created/pending" after this long are checked with the provider.
  PAYMENT_RECONCILE_AFTER_MINUTES: Joi.number().integer().min(1).default(10),
  // Public base URL of this API (the tunnel in dev): webhook + return URLs.
  APP_PUBLIC_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:3001'),
  // The website's page after paying: it gets ?order=<number>. Empty: a plain
  // answer of this API.
  PAYMENT_RETURN_URL: Joi.string().uri().allow('').optional(),
  // Signs the fake provider's webhooks. Never used with a real provider.
  FAKE_PAYMENT_WEBHOOK_SECRET: Joi.string().default('fake-webhook-secret'),
  // Scheduled jobs (payment deadline, reconciliation, outbox relay, daily
  // report) are registered in Redis at startup. Tests turn this off and call
  // the jobs directly.
  JOBS_ENABLED: Joi.boolean().default(true),
  // Run pending migrations as the app starts, before requests and jobs
  // (free staging, no "before deploy" step). Off: run `migrate:prod` first.
  MIGRATE_ON_START: Joi.boolean().default(false),

  // Background jobs (Phase 5).
  // api: HTTP only (adds jobs, never runs them). worker: runs jobs, no HTTP.
  // all: both in one process (local development).
  APP_ROLE: Joi.string().valid('api', 'worker', 'all').default('all'),
  // Redis key prefix for the queues (lets several apps share one Redis).
  QUEUE_PREFIX: Joi.string().default('shop'),
  // First retry delay; it doubles on every attempt.
  JOB_BACKOFF_MS: Joi.number().integer().min(1).default(5000),
  // smtp: real sending (Mailpit locally). brevo: real sending over HTTPS, for
  // hosts that block SMTP (Railway). fake: kept in memory (tests).
  EMAIL_TRANSPORT: Joi.string().valid('smtp', 'brevo', 'fake').default('smtp'),
  // Brevo: SMTP & API > API keys. Its SMTP key (xsmtpsib-...) doesn't work here.
  BREVO_API_KEY: Joi.string().when('EMAIL_TRANSPORT', {
    is: 'brevo',
    then: Joi.string()
      .pattern(/^xkeysib-/)
      .required()
      .messages({
        'string.pattern.base':
          '{{#label}} must be an API key (xkeysib-...), not the SMTP key',
      }),
    otherwise: Joi.string().allow('').optional(),
  }),
  SMTP_URL: Joi.string()
    .uri({ scheme: ['smtp', 'smtps'] })
    .default('smtp://localhost:1025'),
  EMAIL_FROM: Joi.string().default('Shop <no-reply@shop.test>'),
  // Comma-separated. Empty: every admin user gets the alerts.
  ADMIN_ALERT_EMAILS: Joi.string().allow('').default(''),
  // Telegram, for what the staff must act on (docs/19-ads.md). Both or none.
  TELEGRAM_BOT_TOKEN: Joi.string()
    .pattern(/^\d+:[\w-]{30,}$/)
    .allow('')
    .default('')
    // Never the value itself: it is a secret, and this stands in the log.
    .messages({
      'string.pattern.base':
        '{{#label}} must be the token from @BotFather, like 123456789:AA...',
    }),
  TELEGRAM_CHAT_ID: Joi.string()
    .pattern(/^-?\d+$/)
    .messages({
      'string.pattern.base':
        '{{#label}} must be a number, like 123456789 or -1001234567890',
    })
    .when('TELEGRAM_BOT_TOKEN', {
      is: Joi.string().min(1).required(),
      then: Joi.required(),
      otherwise: Joi.string().allow('').default(''),
    }),
  // The dashboard's address: the email about a new order links to it.
  DASHBOARD_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .default(''),
  // The page (web or app deep link) that receives ?token=... to reset a password.
  PASSWORD_RESET_URL: Joi.string()
    .uri()
    .default('http://localhost:3000/reset-password'),
  // The page (web or app deep link) that receives ?token=... to verify an email.
  EMAIL_VERIFY_URL: Joi.string()
    .uri()
    .default('http://localhost:3000/verify-email'),
  // "Yesterday" for the daily report is computed in this time zone.
  REPORT_TIMEZONE: Joi.string()
    .custom((tz: string) => {
      new Intl.DateTimeFormat('en', { timeZone: tz }); // throws if unknown
      return tz;
    })
    .default('Africa/Cairo')
    .messages({ 'any.custom': '{{#label}} must be an IANA time zone' }),
  // Bull Board at /admin/queues (basic auth, user "admin"). Unset: no dashboard.
  QUEUE_DASHBOARD_PASSWORD: Joi.string().min(16).optional(),
  // "Continue with Google" (Google Cloud > Credentials > OAuth client, type
  // "Web application"). Both or neither. Neither: no button.
  GOOGLE_CLIENT_ID: Joi.string()
    .pattern(/^[\w-]+\.apps\.googleusercontent\.com$/)
    .optional(),
  GOOGLE_CLIENT_SECRET: Joi.string().min(10).optional(),
  ...paymobKeys(),
  ...xpayKeys(),
  ...storageKeys(),

  SEED_ADMIN_EMAIL: Joi.string().email().optional(),
  SEED_ADMIN_PASSWORD: Joi.string().min(8).optional(),
  SEED_PRODUCTS: Joi.number().integer().min(1).optional(),
})
  .and('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET')
  // Report ALL problems at once, not just the first one.
  // (@nestjs/config v12 takes a "Standard Schema"; Joi 18 implements it,
  // so Joi options are set on the schema itself.)
  .prefs({ abortEarly: false })
  // Keep other env vars (PATH, HOME, ...) instead of failing on them.
  .unknown(true);
