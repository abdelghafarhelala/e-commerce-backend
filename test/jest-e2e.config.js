// E2E tests: the whole app over HTTP, against the real MongoDB, Redis and
// MinIO (Docker). Since Phase 10, Step 4 test files run in PARALLEL: each
// Jest worker has its own database and Redis prefix (utils/test-world.ts).
const { cpus } = require('node:os');

module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  testEnvironment: 'node',
  testRegex: '.e2e-spec.ts$',
  transform: { '^.+\\.(t|j)s$': 'ts-jest' },
  setupFiles: ['<rootDir>/setup-env.ts'],
  testTimeout: 30000,
  // Decision 5: CPU cores - 1, at most 4, so the Docker services (one
  // MongoDB, one Redis, one MinIO for everybody) aren't overloaded.
  maxWorkers: Math.max(1, Math.min(4, cpus().length - 1)),
};
