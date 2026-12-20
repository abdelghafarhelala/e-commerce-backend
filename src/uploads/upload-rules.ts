/**
 * What we accept (Phase 7 decisions). No SVG: it can contain JavaScript,
 * which would run in the browser of anyone who opens it. No HEIC (iPhone):
 * the app converts to JPEG before uploading.
 */
export const ALLOWED_UPLOAD_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];

/** How long an upload link works. */
export const UPLOAD_LINK_SECONDS = 5 * 60;

/** Upload links one admin may ask for per minute. */
export const UPLOAD_LINKS_PER_MINUTE = 30;
