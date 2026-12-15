/**
 * Migration (Phase 6, Step 5): fill the variant summary (minPrice, maxPrice,
 * inStock, hasDiscount) on every existing product.
 *
 * It uses the SAME code as the nightly check (ProductSummaryService.checkAll),
 * so the migration and the app can never compute the summary differently.
 * Batches of 1,000 products, one $in query for their variants per batch.
 *
 * Safe to run more than once: products that are already correct are skipped.
 *
 *   npm run migrate:product-summary                          # MONGO_URI from .env
 *   MONGO_URI=mongodb://... npm run migrate:product-summary  # another database
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../app.module';
import { ProductSummaryService } from '../../products/product-summary.service';

async function main() {
  // Nest WITHOUT an HTTP server: we only need config + Mongoose models.
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const started = Date.now();
  const result = await app
    .get(ProductSummaryService)
    // No log line per product: on the first run, every product is "wrong".
    .checkAll({ logDifferences: false });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `Product summaries: ${result.checked} checked, ${result.fixed} filled or fixed, in ${seconds}s`,
  );
  await app.close();
}

main().catch((error) => {
  new Logger('Migration').error(error);
  process.exit(1);
});
