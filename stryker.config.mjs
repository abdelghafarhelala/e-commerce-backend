// Phase 10, Step 6 (decision 4): mutation testing on the money code.
// Stryker makes small wrong versions of these files ("mutants": < becomes
// <=, floor becomes ceil, + becomes -) and runs the unit tests for each.
// Tests fail -> the mutant is "killed" (good). Tests pass -> it "survived":
// a change nobody would notice. Slow on purpose-chosen files only, run by
// hand: npm run test:mutation (report in reports/mutation/index.html).
export default {
  testRunner: 'jest',
  jest: { configFile: 'stryker.jest.config.js' },
  mutate: [
    'src/products/pricing.ts',
    'src/products/discount.ts',
    'src/orders/totals.ts',
    'src/coupons/coupon-rules.ts',
  ],
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress', 'html'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  tempDirName: '.stryker-tmp',
  // First run: 80.7 %. After the missing tables: 100 % (108 killed, and one
  // "equivalent" mutant marked in pricing.ts). The run fails under 95 %.
  thresholds: { high: 98, low: 95, break: 95 },
};
