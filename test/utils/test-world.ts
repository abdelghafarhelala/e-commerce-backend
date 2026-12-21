/**
 * Phase 10, Step 4: the "world" of one Jest worker. Test files run in
 * parallel on several workers (separate processes); each gets its own
 * database and Redis prefix, so they never touch each other's data.
 *
 * - database: ecommerce_w<n>_test (still ends in "_test": the safety
 *   check in test-app.ts refuses anything else);
 * - Redis: same server and database (15), keys start with test<n>: queues,
 *   cache, rate limits and token revocations all use QUEUE_PREFIX.
 * Files stay in one bucket: every key contains a unique id.
 */
export function testWorld(workerId: string | undefined): {
  database: string;
  redisPrefix: string;
} {
  const n = workerId ?? '1';
  return { database: `ecommerce_w${n}_test`, redisPrefix: `test${n}` };
}
