// Phase 10, Step 0: unit AND e2e tests in one run, so coverage is measured
// over both and merged into one report (`npm run test:cov:all`).
//
// Two things that are easy to get wrong (both happened):
// - Jest only measures files inside a project's rootDir, so both projects
//   start at the repository root (else src/ is "outside" the e2e project and
//   e2e coverage is silently 0).
// - testTimeout is a global option: set inside a project it is ignored and
//   the slow e2e tests time out after the default 5 seconds.
const pkg = require('./package.json');
const e2e = require('./test/jest-e2e.config.js');

module.exports = {
  rootDir: __dirname,
  testTimeout: e2e.testTimeout,
  maxWorkers: e2e.maxWorkers,
  projects: [
    {
      displayName: 'unit',
      rootDir: __dirname,
      testEnvironment: pkg.jest.testEnvironment,
      transform: pkg.jest.transform,
      moduleFileExtensions: pkg.jest.moduleFileExtensions,
      testRegex: 'src/.*\\.spec\\.ts$',
    },
    {
      displayName: 'e2e',
      rootDir: __dirname,
      testEnvironment: e2e.testEnvironment,
      transform: e2e.transform,
      moduleFileExtensions: e2e.moduleFileExtensions,
      testRegex: 'test/.*\\.e2e-spec\\.ts$',
      setupFiles: ['<rootDir>/test/setup-env.ts'],
    },
  ],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.spec.ts'],
  coverageDirectory: '<rootDir>/coverage',
  coverageReporters: ['text-summary', 'html', 'json-summary'],
  // Phase 10 (decision 1): a floor, just under what we measured after
  // Step 1 (lines 90.8 %, branches 75.7 %, functions 92.1 %, statements
  // 91.0 %). It doesn't make tests good; it stops coverage getting WORSE.
  // Raise it when coverage goes up; never lower it to make a run pass.
  coverageThreshold: {
    global: { lines: 90, branches: 75, functions: 91, statements: 90 },
  },
};
