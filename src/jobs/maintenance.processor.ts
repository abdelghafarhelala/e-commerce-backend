import { Processor } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { PaymentJobsService } from '../orders/payment-jobs.service';
import { ProductSummaryService } from '../products/product-summary.service';
import { ReportsService } from '../reports/reports.service';
import { ReviewsService } from '../reviews/reviews.service';
import { OutboxRelayService } from '../outbox/outbox-relay.service';
import { StockAlertsService } from '../stock-alerts/stock-alerts.service';
import { UploadCleanupService } from '../uploads/upload-cleanup.service';
import { JobProcessor } from './job-processor';
import { MAINTENANCE_QUEUE } from './queues';

/**
 * Scheduled housekeeping. concurrency 1: if a run is slow, the next tick
 * waits for it instead of running at the same time.
 */
@Processor(MAINTENANCE_QUEUE, { autorun: false, concurrency: 1 })
export class MaintenanceProcessor extends JobProcessor {
  private readonly tasks: Record<
    string,
    (data: { date?: string; dryRun?: boolean }) => Promise<unknown>
  > = {
    'outbox-relay': () => this.relay.relayPending(),
    'release-expired-payments': () => this.payments.releaseExpired(),
    'reconcile-payments': () => this.payments.reconcile(),
    // data.date: rebuild a given day (default: yesterday, business time).
    'daily-sales-report': async ({ date }) =>
      (await this.reports.runNightly(new Date(), date)).date,
    // Recompute every product's variant summary; logs and fixes wrong ones.
    'check-product-summaries': () => this.summaries.checkAll(),
    // Unused uploads: mark, then delete 7 days later (data.dryRun: count only).
    'clean-uploads': ({ dryRun }) => this.uploads.run({ dryRun }),
    // Recompute every product's rating copy from its reviews (Phase 9).
    'repair-ratings': () => this.reviews.repairRatings(),
    // "Tell me when it's back": what is in stock again, and who waits for it.
    'send-stock-alerts': () => this.stockAlerts.sendDue(),
  };

  constructor(
    private readonly relay: OutboxRelayService,
    private readonly payments: PaymentJobsService,
    private readonly reports: ReportsService,
    private readonly summaries: ProductSummaryService,
    private readonly uploads: UploadCleanupService,
    private readonly reviews: ReviewsService,
    private readonly stockAlerts: StockAlertsService,
  ) {
    super();
  }

  async handle(
    job: Job<{ date?: string; dryRun?: boolean }>,
  ): Promise<unknown> {
    const task = this.tasks[job.name];
    if (!task) {
      throw new UnrecoverableError(`no maintenance task "${job.name}"`);
    }
    const result = await task(job.data ?? {});
    if (result) {
      this.logger.log(`${job.name}: ${JSON.stringify(result)}`);
    }
    return result; // kept in the job's history (returnvalue)
  }
}
