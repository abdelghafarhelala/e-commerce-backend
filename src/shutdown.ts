import { INestApplicationContext, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ShutdownState } from './health/shutdown-state';

/**
 * Phase 11, Step 4: a deploy without cutting anyone off.
 *
 * When the platform says "please stop" (SIGTERM):
 *  1. /health/ready says 503 at once: the load balancer stops sending us
 *     new shoppers.
 *  2. Wait the drain delay: requests already on their way still arrive.
 *  3. app.close(), in Nest's order: queue workers finish their current job
 *     (the database is still open), the HTTP server stops accepting
 *     connections and answers the requests in progress, then MongoDB and
 *     Redis close.
 *  4. Exit with code 0, before the platform's hard kill (SIGKILL).
 *
 * If it takes longer than the deadline (a job stuck for ever), we log what
 * happened and exit with code 1 ourselves: better than being killed with
 * no word in the logs.
 *
 * Why not Nest's enableShutdownHooks()? It calls app.close() at once, so
 * step 1 would come too late: BullMQ stops its workers in the very first
 * shutdown phase.
 */
export async function gracefulShutdown(
  app: INestApplicationContext,
  options: {
    signal?: string;
    exit?: (code: number) => void;
  } = {},
): Promise<void> {
  const logger = new Logger('Shutdown');
  const config = app.get(ConfigService);
  const drainMs = Number(config.get('SHUTDOWN_DRAIN_MS') ?? 0);
  const timeoutMs = Number(config.get('SHUTDOWN_TIMEOUT_MS') ?? 25_000);
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const started = Date.now();

  const deadline = setTimeout(() => {
    logger.error(
      `shutdown took longer than ${timeoutMs} ms (a request or job still running?): exiting now`,
    );
    exit(1);
  }, timeoutMs);
  deadline.unref(); // the timer alone must not keep the process alive

  logger.log(
    `${options.signal ?? 'shutdown'}: not ready any more, draining ${drainMs} ms`,
  );
  app.get(ShutdownState).begin();
  await new Promise((resolve) => setTimeout(resolve, drainMs));
  try {
    await app.close();
    logger.log(`closed cleanly in ${Date.now() - started} ms`);
  } finally {
    clearTimeout(deadline);
  }
}

/** main.ts and worker.ts: SIGTERM (deploys, docker stop) and Ctrl+C. */
export function closeGracefullyOnSignals(app: INestApplicationContext): void {
  let closing = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      if (closing) {
        return;
      }
      closing = true;
      gracefulShutdown(app, { signal }).then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  }
}
