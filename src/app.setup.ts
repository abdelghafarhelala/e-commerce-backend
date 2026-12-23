import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import type { Express } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { RejectOperatorsPipe } from './common/pipes/reject-operators.pipe';
import { enableApiVersions } from './common/versioning';
import { visitorBehindWebProxy } from './common/web-proxy';
import { requestContext } from './common/request-context';

const LOCALHOST = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/**
 * CORS is enforced by BROWSERS only (curl, Postman and the Flutter mobile app
 * ignore it). It protects logged-in users' browsers from other websites
 * calling this API on their behalf. It is NOT authentication.
 */
export function buildCorsOptions(config: ConfigService): CorsOptions {
  const allowed = config
    .getOrThrow<string>('CORS_ORIGINS')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const isProduction = config.get<string>('NODE_ENV') === 'production';

  return {
    credentials: true,
    origin: (origin, callback) => {
      // No Origin header => not a browser (mobile app, curl, server-to-server).
      if (!origin || allowed.includes(origin)) {
        return callback(null, true);
      }
      // Flutter web in development runs on a random localhost port.
      if (!isProduction && LOCALHOST.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
  };
}

/**
 * Security headers (helmet): about a dozen lines in every answer that tell
 * BROWSERS to be careful (https only, no framing by other sites, trust the
 * Content-Type, only run scripts from our own site) and stop saying "Express".
 * The mobile app ignores them; they protect the pages a browser opens.
 * Swagger UI (/docs) and the queue dashboard work with the strict defaults:
 * they load their scripts from our site, none is written inside the page.
 */
export const securityHeaders = () => helmet();

/**
 * Everything that must be identical in production (main.ts) and in e2e tests.
 * If it's not here, tests are running a different app than the one we ship.
 */
export function configureApp(app: INestApplication): void {
  const config = app.get(ConfigService);
  // Every `new Logger(...)` in the code now writes through Pino (Phase 11).
  app.useLogger(app.get(Logger));
  // Behind N proxies, req.ip comes from X-Forwarded-For. With 0, the header is
  // ignored (anyone can send it) and req.ip is the address that connected.
  const proxies = Number(config.get('TRUST_PROXY') ?? 0);
  const express = app.getHttpAdapter().getInstance() as Express;
  express.set('trust proxy', proxies > 0 ? proxies : false);

  // Before all others: they must see the visitor's address, not our site's.
  app.use(visitorBehindWebProxy(config.get<string>('WEB_PROXY_SECRET')));
  // First of the rest: everything after it (guards, services) can see which request it is.
  app.use(requestContext());
  app.use(securityHeaders());
  // /v1/... (Phase 11, Step 3). Before the routes are registered (init).
  enableApiVersions(app);
  app.enableCors(buildCorsOptions(config));
  app.useGlobalPipes(
    // Runs first: no MongoDB operator keys ("$ne", "$where"...) get in.
    new RejectOperatorsPipe(),
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: {
        exposeDefaultValues: true,
      },
    }),
  );
}
