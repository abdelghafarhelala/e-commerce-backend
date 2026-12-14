import { Processor } from '@nestjs/bullmq';
import { Inject } from '@nestjs/common';
import { Job } from 'bullmq';
import { JobProcessor } from '../jobs/job-processor';
import { EMAILS_QUEUE } from '../jobs/queues';
import { EMAIL_SENDER, type EmailSender } from './email-sender';
import type { EmailJob } from './emails.service';
import { renderEmail } from './templates';

@Processor(EMAILS_QUEUE, { autorun: false, concurrency: 5 })
export class EmailProcessor extends JobProcessor {
  constructor(@Inject(EMAIL_SENDER) private readonly sender: EmailSender) {
    super();
  }

  async process(job: Job<EmailJob>): Promise<void> {
    const { to, template, params } = job.data;
    await this.sender.send({ to, ...renderEmail(template, params) });
  }
}
