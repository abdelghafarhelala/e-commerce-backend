import { Processor } from '@nestjs/bullmq';
import { Inject } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Job, UnrecoverableError } from 'bullmq';
import { Model } from 'mongoose';
import { JobProcessor } from '../jobs/job-processor';
import { EMAILS_QUEUE } from '../jobs/queues';
import {
  EMAIL_SENDER,
  PermanentEmailError,
  type EmailSender,
} from './email-sender';
import { EmailLog, EmailLogDocument } from './email-log.schema';
import type { EmailJob } from './emails.service';
import { renderEmail } from './templates';

const DUPLICATE_KEY = 11000;

@Processor(EMAILS_QUEUE, { autorun: false, concurrency: 5 })
export class EmailProcessor extends JobProcessor {
  constructor(
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
    @InjectModel(EmailLog.name)
    private readonly emailLog: Model<EmailLogDocument>,
  ) {
    super();
  }

  /**
   * Idempotent: 1. already sent? stop. 2. send. 3. remember it.
   * A crash between 2 and 3 can still send twice: a rare duplicate is OK for
   * an email. For money it isn't: that's why refunds pass an idempotency key
   * TO THE PROVIDER, which does this check on its side.
   */
  async process(job: Job<EmailJob>): Promise<void> {
    const { key, to, template, params } = job.data;
    if (await this.emailLog.exists({ key })) {
      return;
    }
    try {
      await this.sender.send({ to, ...renderEmail(template, params) });
    } catch (error) {
      if (error instanceof PermanentEmailError) {
        // Retrying can't create a mailbox: fail now, keep it for a human.
        throw new UnrecoverableError(error.message);
      }
      throw error; // temporary: BullMQ retries with backoff
    }
    try {
      await this.emailLog.create({ key, to, template, sentAt: new Date() });
    } catch (error) {
      if ((error as { code?: number }).code !== DUPLICATE_KEY) {
        throw error;
      }
    }
  }
}
