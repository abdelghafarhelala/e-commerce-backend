/**
 * Fills a NEW, empty database with what a real shop starts from.
 * Run with:  npm run shop:prepare   (docs/19-ads.md)
 */
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { prepareShop, SHOP_CATEGORIES } from './prepare-shop';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  try {
    const config = app.get(ConfigService);
    const email = config.get<string>('SEED_ADMIN_EMAIL');
    const password = config.get<string>('SEED_ADMIN_PASSWORD');
    // No default password: this one opens a real shop.
    if (!email || !password || password.length < 12) {
      throw new Error(
        'Set SEED_ADMIN_EMAIL, and SEED_ADMIN_PASSWORD with 12 characters or more.',
      );
    }
    await prepareShop(app, { email, password });
    console.log(
      `Done: 1 admin, ${SHOP_CATEGORIES.length} main categories, the lists of sizes and colors. No products.`,
    );
  } finally {
    await app.close();
  }
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
