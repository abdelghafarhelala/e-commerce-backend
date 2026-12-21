// Imported FIRST by main.ts and worker.ts: Sentry must start before the
// rest of the app is loaded (Phase 11, Step 2). Does nothing without
// SENTRY_DSN. Settings are read straight from the environment here: Nest's
// ConfigModule hasn't started yet (it also checks them, in env.validation.ts).
import 'dotenv/config';
import { initSentry } from './common/errors/sentry';

initSentry();
