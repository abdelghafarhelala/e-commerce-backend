/**
 * Imported FIRST by jwt-keys.e2e-spec.ts: settings are read when the app
 * module is imported, so they must be set before that. Two known secrets,
 * like in the middle of a key rotation (Phase 8, Step 8).
 */
export const CURRENT_SECRET = 'current-test-secret-0123456789abcdefghij';
export const PREVIOUS_SECRET = 'previous-test-secret-0123456789abcdefghij';
process.env.JWT_ACCESS_SECRET = CURRENT_SECRET;
process.env.JWT_ACCESS_SECRET_PREVIOUS = PREVIOUS_SECRET;
