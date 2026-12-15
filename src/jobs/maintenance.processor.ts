import { Processor } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { PaymentJobsService } from '../orders/payment-jobs.service';
import { OutboxRelayService } from '../outbox/outbox-relay.service';
import { JobProcessor } from './job-processor';
import { MAINTENANCE_QUEUE } from './queues';

/**
 * Scheduled housekeeping. concurrency 1: if a run is slow, the next tick
 * waits for it instead of running at the same time.
 */
@Processor(MAINTENANCE_QUEUE, { autorun: false, concurrency: 1 })
export class MaintenanceProcessor extends JobProcessor {
  private readonly tasks: Record<string, () => Promise<number | void>> = {
    'outbox-relay': () => this.relay.relayPending(),
    'release-expired-payments': () => this.payments.releaseExpired(),
    'reconcile-payments': () => this.payments.reconcile(),
  };

  constructor(
    private readonly relay: OutboxRelayService,
    private readonly payments: PaymentJobsService,
  ) {
    super();
  }

  async process(job: Job): Promise<number | void> {
    const task = this.tasks[job.name];
    if (!task) {
      throw new UnrecoverableError(`no maintenance task "${job.name}"`);
    }
    const result = await task();
    if (result) {
      this.logger.log(`${job.name}: ${result}`);
    }
    return result; // kept in the job's history (returnvalue)
  }
}
