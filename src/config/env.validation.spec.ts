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
        'PAYMOB_CARD_INTEGRATION_ID',
      ]),
    );
  });

  it('paymob with its keys passes', () => {
    const { error } = envValidationSchema.validate({
      ...base,
      PAYMENT_PROVIDER: 'paymob',
      PAYMOB_SECRET_KEY: 'sk',
      PAYMOB_PUBLIC_KEY: 'pk',
      PAYMOB_HMAC_SECRET: 'hmac',
      PAYMOB_CARD_INTEGRATION_ID: '123',
    });
    expect(error).toBeUndefined();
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

  it('rejects an unknown provider', () => {
    const { error } = envValidationSchema.validate({
      ...base,
      PAYMENT_PROVIDER: 'cash-in-envelope',
    });
    expect(error?.details[0].path[0]).toBe('PAYMENT_PROVIDER');
  });
});
