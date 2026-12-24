import { InjectQueue } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, type RepeatOptions } from 'bullmq';
import { APP_ROLE, MAINTENANCE_QUEUE, type AppRole } from './queues';

/**
 * Every schedule of the app, in one place. Stored IN REDIS by BullMQ ("job
 * schedulers"): each server upserts them at startup (same id = same
 * schedule, so 3 servers still give ONE schedule), and every tick becomes
 * ONE job that ONE worker takes. No more @Cron running on every server.
 *
 * The other classic answer is a distributed lock (SET key NX PX ...). It
 * works, but has traps: the lock can expire while the job still runs, and a
 * paused process can wake up believing it still holds it.
 */
@Injectable()
export class SchedulesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SchedulesService.name);

  constructor(
    @InjectQueue(MAINTENANCE_QUEUE) private readonly queue: Queue,
    @Inject(APP_ROLE) private readonly role: AppRole,
    private readonly config: ConfigService,
  ) {}

  schedules(): Record<string, Omit<RepeatOptions, 'key'>> {
    return {
      'outbox-relay': { every: 5_000 },
      'release-expired-payments': { pattern: '* * * * *' },
      'reconcile-payments': { pattern: '*/5 * * * *' },
      'send-stock-alerts': { pattern: '*/5 * * * *' },
      // 02:00 in the shop's time zone, whatever zone the server runs in.
      'daily-sales-report': {
        pattern: '0 2 * * *',
        tz: this.config.getOrThrow<string>('REPORT_TIMEZONE'),
      },
      // 03:30 shop time, after the report: quiet hours for a full pass.
      'check-product-summaries': {
        pattern: '30 3 * * *',
        tz: this.config.getOrThrow<string>('REPORT_TIMEZONE'),
      },
      // 03:45 shop time: rating copies vs the reviews (Phase 9, Step 2).
      'repair-ratings': {
        pattern: '45 3 * * *',
        tz: this.config.getOrThrow<string>('REPORT_TIMEZONE'),
      },
      // 04:00 shop time: unused uploads (Phase 7). Mark, then sweep 7 days later.
      'clean-uploads': {
        pattern: '0 4 * * *',
        tz: this.config.getOrThrow<string>('REPORT_TIMEZONE'),
      },
    };
  }

  async onApplicationBootstrap() {
    const enabled = String(this.config.get('JOBS_ENABLED')) !== 'false';
    if (enabled && this.role !== 'api') {
      await this.register();
    }
  }

  /** Upserts our schedules and removes the ones no longer in the code. */
  async register(): Promise<void> {
    const wanted = this.schedules();
    for (const [id, repeat] of Object.entries(wanted)) {
      await this.queue.upsertJobScheduler(id, repeat, {
        name: id,
        opts: { attempts: 1, removeOnComplete: 100, removeOnFail: 500 },
      });
    }
    for (const existing of await this.queue.getJobSchedulers()) {
      if (existing.key && !(existing.key in wanted)) {
        await this.queue.removeJobScheduler(existing.key);
        this.logger.log(`removed old schedule "${existing.key}"`);
      }
    }
  }
}
