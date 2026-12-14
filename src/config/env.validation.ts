import Joi from 'joi';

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
