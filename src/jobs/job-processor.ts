import { Inject, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { OnWorkerEvent, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { reportCrash } from '../common/errors/sentry';
import { runInJobContext } from '../common/logging/job-context';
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

  /** What the job does: written by each processor. */
  protected abstract handle(job: Job): Promise<unknown>;

  /**
   * Called by BullMQ for each job. Phase 11, Step 0: every log line the job
   * writes carries its id, and one line says how it ended and how long it
   * took (like the line per HTTP request).
   */
  async process(job: Job): Promise<unknown> {
    const context = {
      jobId: String(job.id),
      job: `${job.queueName}/${job.name}`,
    };
    return runInJobContext(context, async () => {
      const started = Date.now();
      try {
        const result = await this.handle(job);
        // Scheduled jobs (the outbox relay runs every 5 s) would fill the
        // log with "done": they are written at debug level only.
        const level = job.repeatJobKey ? 'debug' : 'log';
        this.logger[level]({ durationMs: Date.now() - started }, 'job done');
        return result;
      } catch (error) {
        this.logger.warn(
          {
            durationMs: Date.now() - started,
            attempt: job.attemptsMade + 1,
            error: error instanceof Error ? error.message : String(error),
          },
          'job failed',
        );
        throw error;
      }
    });
  }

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
    // A job that keeps failing is a bug nobody sees otherwise (Phase 11).
    reportCrash(error, {
      jobId: String(job.id),
      job: `${job.queueName}/${job.name}`,
    });
    this.logger.error(
      `DEAD LETTER ${job.queueName}/${job.name} id=${job.id} after ${job.attemptsMade} attempt(s): ${error.message}`,
    );
  }
}
