import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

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
 * Everything that must be identical in production (main.ts) and in e2e tests.
 * If it's not here, tests are running a different app than the one we ship.
 */
export function configureApp(app: INestApplication): void {
  app.enableCors(buildCorsOptions(app.get(ConfigService)));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: {
        exposeDefaultValues: true,
      },
    }),
  );
}
