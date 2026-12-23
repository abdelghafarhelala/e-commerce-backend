// Imported FIRST by web-proxy.e2e-spec.ts: settings are checked at import time
// (see trust-one-proxy.ts).
export const PROXY_SECRET = 'only-for-tests-only-for-tests-only';
process.env.TRUST_PROXY = '1';
process.env.WEB_PROXY_SECRET = PROXY_SECRET;
