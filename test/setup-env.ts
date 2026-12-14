// Runs before every e2e test file (jest "setupFiles").
// Real environment variables win over .env (dotenv never overrides them),
// so tests always use the separate `ecommerce_test` database.
process.env.NODE_ENV = 'test';
process.env.MONGO_URI =
  'mongodb://localhost:27018/ecommerce_test?replicaSet=rs0';
// Cron jobs off: tests call the jobs directly, with a moved clock.
process.env.JOBS_ENABLED = 'false';
// Tests never call a real payment provider, whatever the developer's .env says.
process.env.PAYMENT_PROVIDER = 'fake';
