import { envValidationSchema } from './env.validation';

/** Phase 4, Step 0: provider secrets are required ONLY when that provider is used. */
describe('env validation: payments', () => {
  const base = {
    MONGO_URI: 'mongodb://localhost:27018/x',
    REDIS_URL: 'redis://localhost:6379',
    CORS_ORIGINS: 'http://localhost',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
    JWT_ACCESS_EXPIRES: '15m',
  };

  it('defaults to the fake provider, with no secrets needed', () => {
    const { error, value } = envValidationSchema.validate(base) as {
      error?: Error;
      value: Record<string, unknown>;
    };
    expect(error).toBeUndefined();
    expect(value.PAYMENT_PROVIDER).toBe('fake');
    expect(value.PAYMENT_DEADLINE_MINUTES).toBe(15);
  });

  it('paymob without its keys fails and lists every missing key', () => {
    const { error } = envValidationSchema.validate({
      ...base,
      PAYMENT_PROVIDER: 'paymob',
    });
    const missing = error?.details.map((d) => d.path[0]);
    expect(missing).toEqual(
      expect.arrayContaining([
        'PAYMOB_SECRET_KEY',
        'PAYMOB_PUBLIC_KEY',
        'PAYMOB_HMAC_SECRET',
        'PAYMOB_API_KEY',
        'PAYMOB_CARD_INTEGRATION_ID',
      ]),
    );
  });

  it('paymob with its keys passes', () => {
    const { error } = envValidationSchema.validate({
      ...base,
      PAYMENT_PROVIDER: 'paymob',
      PAYMOB_SECRET_KEY: 'egy_sk_test_1',
      PAYMOB_PUBLIC_KEY: 'egy_pk_test_1',
      PAYMOB_HMAC_SECRET: 'hmac',
      PAYMOB_API_KEY: 'api',
      PAYMOB_CARD_INTEGRATION_ID: '123',
    });
    expect(error).toBeUndefined();
  });

  describe('payment deadline vs the provider page lifetime', () => {
    const xpay = {
      ...base,
      PAYMENT_PROVIDER: 'xpay',
      XPAY_SECRET_KEY: 'sk_test_123',
      XPAY_WEBHOOK_SECRET: 'whsec_1',
    };
    const deadline = (env: Record<string, unknown>) =>
      envValidationSchema.validate(env) as {
        error?: { details: { path: (string | number)[] }[] };
        value: Record<string, unknown>;
      };

    it('xpay defaults to 31 minutes: its page (min 30) closes BEFORE we release the stock', () => {
      expect(deadline(xpay).value.PAYMENT_DEADLINE_MINUTES).toBe(31);
    });

    it('xpay refuses a deadline shorter than its page lifetime (late payments by design)', () => {
      const { error } = deadline({ ...xpay, PAYMENT_DEADLINE_MINUTES: 15 });
      expect(error?.details[0].path[0]).toBe('PAYMENT_DEADLINE_MINUTES');
      expect(
        deadline({ ...xpay, PAYMENT_DEADLINE_MINUTES: 45 }).error,
      ).toBeUndefined();
    });

    it('other providers keep 15 minutes', () => {
      expect(deadline(base).value.PAYMENT_DEADLINE_MINUTES).toBe(15);
    });
  });

  it('xpay needs its secret key and webhook secret, in the right format', () => {
    const missing = envValidationSchema
      .validate({ ...base, PAYMENT_PROVIDER: 'xpay' })
      .error?.details.map((d) => d.path[0]);
    expect(missing).toEqual(
      expect.arrayContaining(['XPAY_SECRET_KEY', 'XPAY_WEBHOOK_SECRET']),
    );
    const publishableByMistake = envValidationSchema.validate({
      ...base,
      PAYMENT_PROVIDER: 'xpay',
      XPAY_SECRET_KEY: 'pk_test_123',
      XPAY_WEBHOOK_SECRET: 'whsec_1',
    }).error;
    expect(publishableByMistake?.details[0].path[0]).toBe('XPAY_SECRET_KEY');
    expect(
      envValidationSchema.validate({
        ...base,
        PAYMENT_PROVIDER: 'xpay',
        XPAY_SECRET_KEY: 'sk_test_123',
        XPAY_WEBHOOK_SECRET: 'whsec_1',
      }).error,
    ).toBeUndefined();
  });

  it("XPay's page: cards and Fawry, never valU (XPay can't send it back)", () => {
    const methods = (XPAY_PAYMENT_METHODS?: string) =>
      envValidationSchema.validate({
        ...base,
        PAYMENT_PROVIDER: 'xpay',
        XPAY_SECRET_KEY: 'sk_test_123',
        XPAY_WEBHOOK_SECRET: 'whsec_1',
        ...(XPAY_PAYMENT_METHODS && { XPAY_PAYMENT_METHODS }),
      });
    const { value } = methods() as { value: Record<string, unknown> };
    expect(value.XPAY_PAYMENT_METHODS).toBe('card,fawry');
    expect(methods('card').error).toBeUndefined();
    expect(methods('card,valu').error).toBeDefined();
    expect(methods('card, fawry').error).toBeDefined();
  });

  it('rejects an unknown provider', () => {
    const { error } = envValidationSchema.validate({
      ...base,
      PAYMENT_PROVIDER: 'cash-in-envelope',
    });
    expect(error?.details[0].path[0]).toBe('PAYMENT_PROVIDER');
  });
});

/** Phase 5, Step 0: queues, emails and reports. */
describe('env validation: background jobs', () => {
  const base = {
    MONGO_URI: 'mongodb://localhost:27018/x',
    REDIS_URL: 'redis://localhost:6379',
    CORS_ORIGINS: 'http://localhost',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
    JWT_ACCESS_EXPIRES: '15m',
  };
  const check = (extra: Record<string, unknown>) =>
    envValidationSchema.validate({ ...base, ...extra }) as {
      error?: { message: string; details: { path: (string | number)[] }[] };
      value: Record<string, unknown>;
    };

  it('runs API and worker in one process by default, mails to Mailpit', () => {
    const { error, value } = check({});
    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      APP_ROLE: 'all',
      EMAIL_TRANSPORT: 'smtp',
      SMTP_URL: 'smtp://localhost:1025',
      REPORT_TIMEZONE: 'Africa/Cairo',
    });
  });

  it('brevo needs its API key, and says so', () => {
    const missing = check({ EMAIL_TRANSPORT: 'brevo' });
    expect(missing.error?.details.map((d) => d.path[0])).toEqual([
      'BREVO_API_KEY',
    ]);
    const { error } = check({
      EMAIL_TRANSPORT: 'brevo',
      BREVO_API_KEY: 'xkeysib-test',
    });
    expect(error).toBeUndefined();
  });

  it("refuses Brevo's SMTP key where its API key belongs", () => {
    const { error } = check({
      EMAIL_TRANSPORT: 'brevo',
      BREVO_API_KEY: 'xsmtpsib-test',
    });
    expect(error?.message).toContain('xkeysib-');
  });

  it('smtp needs no Brevo key (an empty line is fine)', () => {
    expect(check({ BREVO_API_KEY: '' }).error).toBeUndefined();
  });

  it('rejects an unknown role and an unknown time zone', () => {
    const bad = check({ APP_ROLE: 'both', REPORT_TIMEZONE: 'Mars/Olympus' });
    expect(bad.error?.details.map((d) => d.path[0])).toEqual([
      'APP_ROLE',
      'REPORT_TIMEZONE',
    ]);
  });

  it('a queue dashboard password, when set, must be long', () => {
    const weak = check({ QUEUE_DASHBOARD_PASSWORD: 'admin' });
    expect(weak.error?.details[0].path[0]).toBe('QUEUE_DASHBOARD_PASSWORD');
    expect(check({ QUEUE_DASHBOARD_PASSWORD: 'x'.repeat(16) }).error).toBe(
      undefined,
    );
  });
});

/** Phase 7, Step 0: file storage settings work with the local MinIO by default. */
describe('env validation: file storage', () => {
  const base = {
    MONGO_URI: 'mongodb://localhost:27018/x',
    REDIS_URL: 'redis://localhost:6379',
    CORS_ORIGINS: 'http://localhost',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
    JWT_ACCESS_EXPIRES: '15m',
  };
  const validate = (env: Record<string, unknown>) =>
    envValidationSchema.validate(env) as {
      error?: { details: { path: (string | number)[] }[] };
      value: Record<string, unknown>;
    };

  it('has defaults that work with the local MinIO', () => {
    const { error, value } = validate(base);
    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      STORAGE_ENDPOINT: 'http://localhost:9000',
      STORAGE_REGION: 'us-east-1',
      STORAGE_BUCKET: 'ecommerce',
      STORAGE_ACCESS_KEY: 'minioadmin',
      STORAGE_SECRET_KEY: 'minioadmin',
      STORAGE_PUBLIC_URL: 'http://localhost:9000/ecommerce',
      UPLOAD_MAX_BYTES: 10 * 1024 * 1024,
    });
  });

  it('an empty endpoint means real Amazon S3', () => {
    const { error, value } = validate({ ...base, STORAGE_ENDPOINT: '' });
    expect(error).toBeUndefined();
    expect(value.STORAGE_ENDPOINT).toBe('');
  });

  it('production has no default storage keys: they must be set', () => {
    const { error } = validate({ ...base, NODE_ENV: 'production' });
    expect(error?.details.map((d) => d.path[0])).toEqual(
      expect.arrayContaining(['STORAGE_ACCESS_KEY', 'STORAGE_SECRET_KEY']),
    );
  });

  it('refuses a bucket name S3 would refuse, and a zero max size', () => {
    const { error } = validate({
      ...base,
      STORAGE_BUCKET: 'My_Bucket',
      UPLOAD_MAX_BYTES: 0,
    });
    expect(error?.details.map((d) => d.path[0])).toEqual(
      expect.arrayContaining(['STORAGE_BUCKET', 'UPLOAD_MAX_BYTES']),
    );
  });
});

/** Phase 8, Step 0: X-Forwarded-For is trusted only when we say so. */
describe('env validation: TRUST_PROXY', () => {
  const base = {
    MONGO_URI: 'mongodb://localhost:27018/x',
    REDIS_URL: 'redis://localhost:6379',
    CORS_ORIGINS: 'http://localhost',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
    JWT_ACCESS_EXPIRES: '15m',
  };
  const validate = (env: Record<string, unknown>) =>
    envValidationSchema.validate(env) as {
      error?: { details: { path: (string | number)[] }[] };
      value: Record<string, unknown>;
    };

  it('is off (0 proxies) by default', () => {
    const { error, value } = validate(base);
    expect(error).toBeUndefined();
    expect(value.TRUST_PROXY).toBe(0);
  });

  it('takes the number of proxies in front of the app', () => {
    expect(validate({ ...base, TRUST_PROXY: '2' }).value.TRUST_PROXY).toBe(2);
  });

  it('refuses "true" (trust everybody) and negative numbers', () => {
    for (const bad of ['true', '-1', 'abc']) {
      const { error } = validate({ ...base, TRUST_PROXY: bad });
      expect(error?.details.map((d) => d.path[0])).toEqual(['TRUST_PROXY']);
    }
  });
});

/** The dashboard online: a secret shared with our own web site. */
describe('env validation: WEB_PROXY_SECRET', () => {
  const validate = (secret?: string) =>
    envValidationSchema.validate({
      MONGO_URI: 'mongodb://localhost:27018/x',
      REDIS_URL: 'redis://localhost:6379',
      CORS_ORIGINS: 'http://localhost',
      JWT_ACCESS_SECRET: 'x'.repeat(32),
      JWT_ACCESS_EXPIRES: '15m',
      ...(secret !== undefined && { WEB_PROXY_SECRET: secret }),
    }) as { error?: { details: { path: (string | number)[] }[] } };

  it('may be left out, but a short one is refused', () => {
    expect(validate().error).toBeUndefined();
    expect(validate('y'.repeat(32)).error).toBeUndefined();
    expect(validate('short').error?.details.map((d) => d.path[0])).toEqual([
      'WEB_PROXY_SECRET',
    ]);
  });
});

/** Phase 8, Step 4: short access tokens (decision 4). */
describe('env validation: JWT_ACCESS_EXPIRES', () => {
  const base = {
    MONGO_URI: 'mongodb://localhost:27018/x',
    REDIS_URL: 'redis://localhost:6379',
    CORS_ORIGINS: 'http://localhost',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
  };
  const validate = (env: Record<string, unknown>) =>
    envValidationSchema.validate(env) as {
      error?: { details: { path: (string | number)[]; message: string }[] };
      value: Record<string, unknown>;
    };

  it('is 15 minutes when not set', () => {
    const { error, value } = validate(base);
    expect(error).toBeUndefined();
    expect(value.JWT_ACCESS_EXPIRES).toBe('15m');
  });

  it('accepts seconds, minutes or hours up to 1 hour', () => {
    for (const ok of ['30s', '5m', '15m', '60m', '1h']) {
      expect(
        validate({ ...base, JWT_ACCESS_EXPIRES: ok }).error,
      ).toBeUndefined();
    }
  });

  it('refuses longer than 1 hour (a token can not be taken back sooner)', () => {
    for (const bad of ['90m', '2h', '7d', '3600000', 'soon']) {
      const { error } = validate({ ...base, JWT_ACCESS_EXPIRES: bad });
      expect(error?.details.map((d) => d.path[0])).toEqual([
        'JWT_ACCESS_EXPIRES',
      ]);
    }
  });
});

/** Phase 8, Step 8: production never runs on the example secrets. */
describe('env validation: secrets in production', () => {
  const EXAMPLE_JWT = 'change-me-to-a-long-random-string-at-least-32-chars';
  const strong = 'k3Jq9vZ2-real-looking-secret-0123456789abcdef';
  const production = {
    NODE_ENV: 'production',
    MONGO_URI: 'mongodb://db:27017/shop',
    REDIS_URL: 'redis://redis:6379',
    CORS_ORIGINS: 'https://shop.example',
    JWT_ACCESS_SECRET: strong,
    PAYMENT_PROVIDER: 'paymob',
    PAYMOB_SECRET_KEY: 'egy_sk_live_1',
    PAYMOB_PUBLIC_KEY: 'egy_pk_live_1',
    PAYMOB_HMAC_SECRET: 'hmac',
    PAYMOB_API_KEY: 'api',
    PAYMOB_CARD_INTEGRATION_ID: 1,
    STORAGE_ACCESS_KEY: 'AKIAREALKEY',
    STORAGE_SECRET_KEY: 'real-storage-secret',
  };
  const problems = (env: Record<string, unknown>) =>
    (envValidationSchema.validate(env).error?.details ?? []).map(
      (d) => d.path[0],
    );

  it('a production setup with real secrets starts', () => {
    expect(problems(production)).toEqual([]);
  });

  it('refuses the JWT secret from .env.example, or anything with "change-me"', () => {
    expect(problems({ ...production, JWT_ACCESS_SECRET: EXAMPLE_JWT })).toEqual(
      ['JWT_ACCESS_SECRET'],
    );
    expect(
      problems({
        ...production,
        JWT_ACCESS_SECRET: 'please-change-me-' + 'x'.repeat(32),
      }),
    ).toEqual(['JWT_ACCESS_SECRET']);
  });

  it('refuses the local MinIO login (minioadmin)', () => {
    expect(
      problems({
        ...production,
        STORAGE_ACCESS_KEY: 'minioadmin',
        STORAGE_SECRET_KEY: 'minioadmin',
      }),
    ).toEqual(['STORAGE_ACCESS_KEY', 'STORAGE_SECRET_KEY']);
  });

  it('refuses the fake payment provider: its webhook secret is public (in this repo)', () => {
    expect(problems({ ...production, PAYMENT_PROVIDER: 'fake' })).toEqual([
      'PAYMENT_PROVIDER',
    ]);
  });

  it('development keeps working with the examples', () => {
    expect(
      problems({
        MONGO_URI: 'mongodb://localhost:27018/x',
        REDIS_URL: 'redis://localhost:6379',
        CORS_ORIGINS: 'http://localhost',
        JWT_ACCESS_SECRET: EXAMPLE_JWT,
      }),
    ).toEqual([]);
  });

  describe('JWT_ACCESS_SECRET_PREVIOUS (key rotation)', () => {
    it('is optional', () => {
      expect(problems(production)).toEqual([]);
    });
    it('must be as long as a real secret, and not the same as the current one', () => {
      expect(
        problems({ ...production, JWT_ACCESS_SECRET_PREVIOUS: 'short' }),
      ).toEqual(['JWT_ACCESS_SECRET_PREVIOUS']);
      expect(
        problems({ ...production, JWT_ACCESS_SECRET_PREVIOUS: strong }),
      ).toEqual(['JWT_ACCESS_SECRET_PREVIOUS']);
      expect(
        problems({ ...production, JWT_ACCESS_SECRET_PREVIOUS: 'z'.repeat(40) }),
      ).toEqual([]);
    });
  });
});

/**
 * Phase 11, Step 8: one image, three stages. Staging and production both run
 * the production build (NODE_ENV=production); APP_ENV says which copy this is.
 */
describe('env validation: stages (APP_ENV)', () => {
  const live = {
    NODE_ENV: 'production',
    MONGO_URI: 'mongodb://db:27017/shop',
    REDIS_URL: 'redis://redis:6379',
    CORS_ORIGINS: 'https://shop.example',
    JWT_ACCESS_SECRET: 'k3Jq9vZ2-real-looking-secret-0123456789abcdef',
    STORAGE_ACCESS_KEY: 'AKIAREALKEY',
    STORAGE_SECRET_KEY: 'real-storage-secret',
    PAYMENT_PROVIDER: 'xpay',
    XPAY_WEBHOOK_SECRET: 'whsec_1',
  };
  const check = (env: Record<string, unknown>) => {
    const { error, value } = envValidationSchema.validate(env) as {
      error?: { details: { path: (string | number)[] }[] };
      value: Record<string, unknown>;
    };
    return {
      problems: (error?.details ?? []).map((d) => d.path[0]),
      appEnv: value.APP_ENV,
    };
  };

  it.each([
    ['development', 'development'],
    ['test', 'test'],
    ['production', 'production'],
  ])('without APP_ENV, NODE_ENV=%s means the %s stage', (nodeEnv, stage) => {
    const env =
      nodeEnv === 'production'
        ? { ...live, XPAY_SECRET_KEY: 'sk_live_1' }
        : { ...live, NODE_ENV: nodeEnv, XPAY_SECRET_KEY: 'sk_test_1' };
    expect(check(env)).toEqual({ problems: [], appEnv: stage });
  });

  it('staging takes test-mode payment keys, and refuses live ones (real money)', () => {
    const staging = { ...live, APP_ENV: 'staging' };
    expect(
      check({ ...staging, XPAY_SECRET_KEY: 'sk_test_1' }).problems,
    ).toEqual([]);
    expect(
      check({ ...staging, XPAY_SECRET_KEY: 'rk_test_1' }).problems,
    ).toEqual([]);
    expect(
      check({ ...staging, XPAY_SECRET_KEY: 'sk_live_1' }).problems,
    ).toEqual(['XPAY_SECRET_KEY']);
  });

  it('production refuses test-mode keys (orders that collect no money)', () => {
    expect(check({ ...live, XPAY_SECRET_KEY: 'sk_test_1' }).problems).toEqual([
      'XPAY_SECRET_KEY',
    ]);
    expect(check({ ...live, XPAY_SECRET_KEY: 'sk_live_1' }).problems).toEqual(
      [],
    );
  });

  it('Paymob: the same for both of its keys, and the wallet number is optional', () => {
    const problems = (mode: string, appEnv: string, more: object = {}) =>
      check({
        ...live,
        APP_ENV: appEnv,
        PAYMENT_PROVIDER: 'paymob',
        PAYMOB_SECRET_KEY: `egy_sk_${mode}_1`,
        PAYMOB_PUBLIC_KEY: `egy_pk_${mode}_1`,
        PAYMOB_HMAC_SECRET: 'hmac',
        PAYMOB_API_KEY: 'api',
        PAYMOB_CARD_INTEGRATION_ID: '1',
        ...more,
      }).problems;
    const both = ['PAYMOB_SECRET_KEY', 'PAYMOB_PUBLIC_KEY'];
    expect(problems('test', 'staging')).toEqual([]);
    expect(problems('live', 'production')).toEqual([]);
    expect(problems('live', 'staging')).toEqual(both);
    expect(problems('test', 'production')).toEqual(both);
    const wallet = (value: string) =>
      problems('test', 'staging', { PAYMOB_WALLET_INTEGRATION_ID: value });
    expect(wallet('2')).toEqual([]);
    expect(wallet('')).toEqual([]);
    expect(wallet('vodafone')).toEqual(['PAYMOB_WALLET_INTEGRATION_ID']);
  });

  it('staging and production run the production build (NODE_ENV=production)', () => {
    expect(
      check({
        ...live,
        NODE_ENV: 'development',
        APP_ENV: 'staging',
        XPAY_SECRET_KEY: 'sk_test_1',
      }).problems,
    ).toEqual(['APP_ENV']);
  });
});

describe('env validation: login with Google', () => {
  const base = {
    MONGO_URI: 'mongodb://localhost:27018/x',
    REDIS_URL: 'redis://localhost:6379',
    CORS_ORIGINS: 'http://localhost',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
    JWT_ACCESS_EXPIRES: '15m',
  };
  const id = { GOOGLE_CLIENT_ID: '1-a.apps.googleusercontent.com' };
  const secret = { GOOGLE_CLIENT_SECRET: 'a-long-secret' };

  it('needs both settings or neither', () => {
    const works = (more: object) =>
      !envValidationSchema.validate({ ...base, ...more }).error;
    expect(works({})).toBe(true);
    expect(works({ ...id, ...secret })).toBe(true);
    expect(works(id)).toBe(false);
    expect(works(secret)).toBe(false);
    expect(works({ ...secret, GOOGLE_CLIENT_ID: 'my shop' })).toBe(false);
  });
});

describe('env validation: Telegram', () => {
  const token = `123456789:${'a'.repeat(35)}`;
  const problem = (settings: Record<string, string>) =>
    envValidationSchema.validate(
      {
        MONGO_URI: 'mongodb://localhost:27018/x',
        REDIS_URL: 'redis://localhost:6379',
        CORS_ORIGINS: 'http://localhost',
        JWT_ACCESS_SECRET: 'x'.repeat(32),
        JWT_ACCESS_EXPIRES: '15m',
        ...settings,
      },
      { abortEarly: false },
    ).error?.message;

  it('off without them, or left empty; on with both', () => {
    const off = { TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' };
    const on = { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: '-1001234' };
    expect([problem({}), problem(off), problem(on)]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('a token without a chat, or a wrong one: says so, without the token', () => {
    const alone = problem({ TELEGRAM_BOT_TOKEN: token });
    const empty = problem({ TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: '' });
    const wrong = problem({
      TELEGRAM_BOT_TOKEN: `bot${token}`,
      TELEGRAM_CHAT_ID: '1',
    });
    expect(alone).toContain('TELEGRAM_CHAT_ID');
    expect(empty).toContain('TELEGRAM_CHAT_ID');
    expect(wrong).toContain('@BotFather');
    expect(`${alone}${empty}${wrong}`).not.toContain(token);
  });
});
