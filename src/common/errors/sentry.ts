import * as Sentry from '@sentry/nestjs';
import type { ErrorEvent } from '@sentry/nestjs';

type SentryOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;

/**
 * Phase 11, Step 2: crashes are reported to Sentry, which groups them
 * ("this happened 47 times since 10:00") and emails us.
 *
 * OFF unless SENTRY_DSN is set: tests, your Mac and anyone without a Sentry
 * account are unaffected. Only real crashes are sent (500s and jobs that
 * failed for good); a 404 is the client's mistake, not our bug.
 */
export function initSentry(
  env: NodeJS.ProcessEnv = process.env,
  transport?: SentryOptions['transport'],
): boolean {
  if (!env.SENTRY_DSN) {
    return false;
  }
  Sentry.init({
    dsn: env.SENTRY_DSN,
    // Which copy the crash came from (Phase 11, Step 8).
    environment:
      env.SENTRY_ENVIRONMENT || env.APP_ENV || env.NODE_ENV || 'development',
    release: env.SENTRY_RELEASE,
    // What Sentry may collect by itself: nothing personal or secret.
    dataCollection: {
      userInfo: false, // we set the user id ourselves, nothing more
      cookies: false,
      httpBodies: [], // bodies hold passwords, addresses, card data
      httpHeaders: { request: { deny: SECRET_HEADERS }, response: false },
      urlQueryParams: { deny: SECRET_QUERY_KEYS },
    },
    // Errors only; no performance tracing (it costs, and we don't need it yet).
    tracesSampleRate: 0,
    beforeSend: scrub,
    ...(transport ? { transport } : {}),
  });
  return true;
}

const HIDDEN = '[Redacted]';
const SECRET_HEADERS = [
  'authorization',
  'cookie',
  'x-fake-signature',
  'xpay-signature',
  'x-proxy-secret',
];
const SECRET_QUERY_KEYS = [
  'token',
  'hmac',
  'signature',
  'code',
  'password',
  'secret',
  'key',
];
const SECRET_QUERY = new RegExp(
  `\\b(${SECRET_QUERY_KEYS.join('|')})=[^&]*`,
  'gi',
);

/** Telegram wants its secret in the address: /bot<token>/sendMessage */
const TELEGRAM_TOKEN = /\/bot\d+:[\w-]+/g;

/**
 * The last check before anything leaves our server: no tokens, cookies,
 * passwords or request bodies; of the user, only the id.
 */
export function scrub(event: ErrorEvent): ErrorEvent {
  const request = event.request;
  if (request) {
    for (const name of Object.keys(request.headers ?? {})) {
      if (SECRET_HEADERS.includes(name.toLowerCase())) {
        request.headers![name] = HIDDEN;
      }
    }
    delete request.cookies;
    delete request.data;
    if (typeof request.query_string === 'string') {
      request.query_string = request.query_string.replace(
        SECRET_QUERY,
        `$1=${HIDDEN}`,
      );
    }
    if (request.url) {
      request.url = request.url.replace(SECRET_QUERY, `$1=${HIDDEN}`);
    }
  }
  for (const { data } of event.breadcrumbs ?? []) {
    if (typeof data?.url === 'string') {
      data.url = data.url
        .replace(TELEGRAM_TOKEN, `/bot${HIDDEN}`)
        .replace(SECRET_QUERY, `$1=${HIDDEN}`);
    }
  }
  if (event.user) {
    event.user = { id: event.user.id };
  }
  return event;
}

/** Sends one crash, with what helps to find it. A no-op when Sentry is off. */
export function reportCrash(
  error: unknown,
  context: {
    requestId?: string;
    route?: string;
    userId?: string;
    jobId?: string;
    job?: string;
  },
): void {
  Sentry.withScope((scope) => {
    for (const [key, value] of Object.entries(context)) {
      if (value && key !== 'userId') {
        scope.setTag(key, value);
      }
    }
    if (context.userId) {
      scope.setUser({ id: context.userId });
    }
    Sentry.captureException(error);
  });
}
