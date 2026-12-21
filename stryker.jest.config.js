// The unit tests Stryker runs for each mutant: only the fast ones that test
// the money files (the whole unit suite would work, just slower).
const pkg = require('./package.json');

module.exports = {
  ...pkg.jest,
  testRegex:
    '(pricing|discount|totals|coupon-rules|money\\.properties|product-summary)\\.spec\\.ts$',
};
