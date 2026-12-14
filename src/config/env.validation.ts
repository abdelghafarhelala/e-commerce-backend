import Joi from 'joi';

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
    XPAY_SECRET_KEY: whenXPay(Joi.string().pattern(/^(sk|rk)_(test|live)_/)),
    // whsec_... of the webhook endpoint (Developers > Webhooks).
    XPAY_WEBHOOK_SECRET: whenXPay(Joi.string().pattern(/^whsec_/)),
    XPAY_BASE_URL: Joi.string().uri().default('https://api.xpay.app'),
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
  return {
    PAYMOB_SECRET_KEY: whenPaymob(Joi.string()),
    PAYMOB_PUBLIC_KEY: whenPaymob(Joi.string()),
    PAYMOB_HMAC_SECRET: whenPaymob(Joi.string()),
    PAYMOB_CARD_INTEGRATION_ID: whenPaymob(Joi.number().integer()),
    PAYMOB_BASE_URL: Joi.string().uri().default('https://accept.paymob.com'),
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
  PORT: Joi.number().port().default(3001),

  MONGO_URI: Joi.string()
    .uri({ scheme: ['mongodb', 'mongodb+srv'] })
    .required(),
  REDIS_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .required(),

  // Comma-separated browser origins allowed to call the API with credentials.
  // Outside production, any http://localhost:<port> is also allowed.
  CORS_ORIGINS: Joi.string().required(),

  JWT_ACCESS_SECRET: Joi.string().min(32).required(),
  JWT_ACCESS_EXPIRES: Joi.string().required(),
  // Refresh tokens are random strings stored as sessions (not JWTs),
  // so they need a lifetime but no signing secret.
  REFRESH_TOKEN_TTL_DAYS: Joi.number().integer().min(1).default(30),

  // Checkout shipping, integers in minor units (piasters).
  SHIPPING_FEE: Joi.number().integer().min(0).default(5000),
  FREE_SHIPPING_THRESHOLD: Joi.number().integer().min(0).default(100000),

  // Payments (Phase 4). Tests and CI use the fake provider: no secrets.
  PAYMENT_PROVIDER: Joi.string()
    .valid('fake', 'paymob', 'xpay')
    .default('fake'),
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
  // Payments still "created/pending" after this long are checked with the provider.
  PAYMENT_RECONCILE_AFTER_MINUTES: Joi.number().integer().min(1).default(10),
  // Public base URL of this API (the tunnel in dev): webhook + return URLs.
  APP_PUBLIC_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:3001'),
  // Signs the fake provider's webhooks. Never used with a real provider.
  FAKE_PAYMENT_WEBHOOK_SECRET: Joi.string().default('fake-webhook-secret'),
  // Cron jobs (payment deadline, reconciliation). Tests call the jobs directly.
  JOBS_ENABLED: Joi.boolean().default(true),
  ...paymobKeys(),
  ...xpayKeys(),

  SEED_ADMIN_EMAIL: Joi.string().email().optional(),
  SEED_ADMIN_PASSWORD: Joi.string().min(8).optional(),
  SEED_PRODUCTS: Joi.number().integer().min(1).optional(),
})
  // Report ALL problems at once, not just the first one.
  // (@nestjs/config v12 takes a "Standard Schema"; Joi 18 implements it,
  // so Joi options are set on the schema itself.)
  .prefs({ abortEarly: false })
  // Keep other env vars (PATH, HOME, ...) instead of failing on them.
  .unknown(true);
