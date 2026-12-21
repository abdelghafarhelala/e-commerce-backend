import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerModule, type Params } from 'nestjs-pino';
import type { DestinationStream, LevelWithSilent } from 'pino';
import type { Options } from 'pino-http';
import { REQUEST_ID_HEADER } from '../request-context';
import { currentJob } from './job-context';

/**
 * Phase 11, Step 0: logs a computer can read.
 *
 * Every line is one JSON object (Pino). Lines written while a request is
 * being handled carry its `requestId`: the same id as the `X-Request-Id`
 * answer header and the audit log. When the request ends, one more line
 * says what it was, what it answered and how long it took.
 *
 * Our 12 files keep using `new Logger(...)` from @nestjs/common: main.ts
 * sends Nest's logger to Pino (app.useLogger), so nothing else changes.
 */

/** Where lines go. Tests replace it to read what was logged. */
export const LOG_OUTPUT = Symbol('LOG_OUTPUT');
export interface LogOutput {
  stream?: DestinationStream;
  level?: LevelWithSilent;
}

/**
 * Query values that must never be written down: links carry tokens
 * (?token= in reset/verify links), Paymob sends ?hmac= on webhooks.
 */
const SECRET_QUERY_KEYS = new Set([
  'token',
  'hmac',
  'signature',
  'code',
  'password',
  'secret',
  'key',
]);

/** "/a?token=abc&q=mug" -> "/a?token=[Redacted]&q=mug". */
export function safeUrl(url: string | undefined): string {
  if (!url) {
    return '';
  }
  const at = url.indexOf('?');
  if (at < 0) {
    return url;
  }
  const params = new URLSearchParams(url.slice(at + 1));
  for (const key of [...params.keys()]) {
    if (SECRET_QUERY_KEYS.has(key.toLowerCase())) {
      params.set(key, '[Redacted]');
    }
  }
  // URLSearchParams would write "[Redacted]" as "%5BRedacted%5D".
  return `${url.slice(0, at)}?${params.toString().replace(/%5BRedacted%5D/g, '[Redacted]')}`;
}

/** Field names hidden wherever they appear in a logged object. */
const REDACT = [
  'password',
  'newPassword',
  'currentPassword',
  'token',
  'accessToken',
  'refreshToken',
  'authorization',
  'cookie',
].flatMap((key) => [key, `*.${key}`, `*.*.${key}`]);

export function pinoParams(config: ConfigService, output: LogOutput): Params {
  const level =
    output.level ?? config.get<LevelWithSilent>('LOG_LEVEL') ?? 'info';
  const pretty = !output.stream && config.get('LOG_FORMAT') === 'pretty';

  const options: Options = {
    level,
    // The id made by our requestContext() middleware (Phase 8), which
    // runs first and puts it on the answer.
    genReqId: (_req: IncomingMessage, res: ServerResponse) => {
      const id = res.getHeader(REQUEST_ID_HEADER);
      return typeof id === 'string' ? id : randomUUID();
    },
    customAttributeKeys: { reqId: 'requestId' },
    // The id on every line of the request (not hidden inside `req`).
    quietReqLogger: true,
    // Health checks come every few seconds from the platform: noise.
    autoLogging: {
      ignore: (req: IncomingMessage) => (req.url ?? '').startsWith('/health'),
    },
    // A 500 is our bug; a 4xx is the client's mistake, worth a warning.
    customLogLevel: (_req, res, error) =>
      error || res.statusCode >= 500
        ? 'error'
        : res.statusCode >= 400
          ? 'warn'
          : 'info',
    customSuccessMessage: (req, res) =>
      `${req.method} ${safeUrl(req.url).split('?')[0]} ${res.statusCode}`,
    customErrorMessage: (req, res) =>
      `${req.method} ${safeUrl(req.url).split('?')[0]} ${res.statusCode}`,
    // Only what helps; no headers at all (Authorization, cookies).
    serializers: {
      req: (req: { method?: string; url?: string }) => ({
        method: req.method,
        url: safeUrl(req.url),
      }),
      res: (res: { statusCode?: number }) => ({
        statusCode: res.statusCode,
      }),
    },
    redact: { paths: REDACT, censor: '[Redacted]' },
    // Lines written inside a queue job carry the job's id.
    mixin: () => ({ ...currentJob() }),
    // Readable lines on your Mac; JSON everywhere else.
    transport: pretty
      ? {
          target: 'pino-pretty',
          options: { singleLine: true, ignore: 'pid,hostname' },
        }
      : undefined,
  };
  // Pino takes either a transport (pretty) or a stream, not both.
  return {
    pinoHttp: pretty ? options : [options, output.stream ?? process.stdout],
  };
}

@Global()
@Module({
  providers: [{ provide: LOG_OUTPUT, useValue: {} satisfies LogOutput }],
  exports: [LOG_OUTPUT],
})
class LogOutputModule {}

export const LoggingModule = LoggerModule.forRootAsync({
  imports: [LogOutputModule],
  inject: [ConfigService, LOG_OUTPUT],
  useFactory: pinoParams,
});
