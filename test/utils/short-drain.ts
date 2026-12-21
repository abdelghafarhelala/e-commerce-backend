// Imported FIRST by shutdown.e2e-spec.ts: settings are read when the app
// module is imported. A short drain delay (production: 5 s), so the test
// can see "not ready, but still answering" without waiting long.
process.env.SHUTDOWN_DRAIN_MS = '300';
