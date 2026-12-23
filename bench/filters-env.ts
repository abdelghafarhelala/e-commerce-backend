// Imported FIRST by filters.ts, before the app reads its settings.
// Real variables win over .env, so the bench never meets another database.
Object.assign(process.env, {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  MONGO_URI: 'mongodb://localhost:27018/filters_bench_test?replicaSet=rs0',
  REDIS_URL: 'redis://localhost:6379/15',
  QUEUE_PREFIX: 'filters-bench-test',
  APP_ROLE: 'api',
  JOBS_ENABLED: 'false',
  EMAIL_TRANSPORT: 'fake',
  PAYMENT_PROVIDER: 'fake',
  STORAGE_ENDPOINT: 'http://localhost:9000',
  STORAGE_BUCKET: 'ecommerce-test',
  STORAGE_ACCESS_KEY: 'minioadmin',
  STORAGE_SECRET_KEY: 'minioadmin',
  STORAGE_PUBLIC_URL: 'http://localhost:9000/ecommerce-test',
});

export {};
