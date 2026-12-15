import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { setupQueueDashboard } from './jobs/queue-dashboard';

function setupSwagger(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('E-commerce API')
    .setDescription('Admin dashboard + shopper app API')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document, {
    swaggerOptions: { persistAuthorization: true },
  });
}

async function bootstrap() {
  // rawBody: webhook signatures are checked over the exact bytes received.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  const config = app.get(ConfigService);
  if (config.get('APP_ROLE') === 'worker') {
    // A worker serves no HTTP: it's started with `npm run start:worker`.
    throw new Error('APP_ROLE=worker: start src/worker.ts, not main.ts');
  }

  configureApp(app);
  // SIGTERM (a deploy, Docker stop) -> Nest's shutdown hooks: workers stop
  // taking jobs and finish the running ones, then connections close.
  app.enableShutdownHooks();
  setupQueueDashboard(app, config.get<string>('QUEUE_DASHBOARD_PASSWORD'));

  // API docs are useful for attackers too: never expose them in production.
  if (config.get<string>('NODE_ENV') !== 'production') {
    setupSwagger(app);
  }

  await app.listen(config.getOrThrow<number>('PORT'));
}
void bootstrap();
