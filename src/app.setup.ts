import { INestApplication, ValidationPipe } from '@nestjs/common';

/**
 * Everything that must be identical in production (main.ts) and in e2e tests.
 * If it's not here, tests are running a different app than the one we ship.
 */
export function configureApp(app: INestApplication): void {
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
