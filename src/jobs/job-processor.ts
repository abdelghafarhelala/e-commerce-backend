import { Inject, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { OnWorkerEvent, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { APP_ROLE, type AppRole } from './queues';

/**
 * Base class of every processor. Processors are declared with
 * `autorun: false`: every process KNOWS them (so it can add their jobs), but
 * only `worker` and `all` processes RUN them. An API server never picks up
 * jobs, so slow jobs can't slow down HTTP requests.
 */
export abstract class JobProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  protected readonly logger = new Logger(this.constructor.name);
  @Inject(APP_ROLE) private readonly appRole!: AppRole;

  onApplicationBootstrap() {
    if (this.appRole === 'api') {
      return;
    }
    // run() resolves only when the worker closes (shutdown): don't await it.
    this.worker.run().catch((error: unknown) => {
      this.logger.error(`worker stopped: ${String(error)}`);
    });
  }

  /**
   * Fires on EVERY failed attempt; `finishedOn` is set only when BullMQ
   * gives up (no attempts left, or UnrecoverableError). The job then stays
   * in the queue's failed set: our dead-letter list (GET /admin/jobs/failed).
   */
  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error) {
    if (!job?.finishedOn) {
      return; // will be retried
    }
    this.logger.error(
      `DEAD LETTER ${job.queueName}/${job.name} id=${job.id} after ${job.attemptsMade} attempt(s): ${error.message}`,
    );
  }
}
