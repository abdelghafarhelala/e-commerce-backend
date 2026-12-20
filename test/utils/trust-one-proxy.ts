// Imported FIRST by trust-proxy.e2e-spec.ts. The settings are checked when
// app.module.ts is loaded (at import time), so setting them in beforeAll
// would be too late.
process.env.TRUST_PROXY = '1';
