import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import { EMAILS_QUEUE, toJobId } from '../jobs/queues';
import type { EmailParams, EmailTemplate } from './templates';

/** What an email job carries: small, plain data (no documents). */
export interface EmailJob<T extends EmailTemplate = EmailTemplate> {
  /** "Only once" key, e.g. order-paid:ORD-2026-000001. */
  key: string;
  to: string;
  template: T;
  params: EmailParams<T>;
}

/** Producer side: callers ask for an email; the worker sends it later. */
@Injectable()
export class EmailsService {
  constructor(@InjectQueue(EMAILS_QUEUE) private readonly queue: Queue) {}

  async enqueue<T extends EmailTemplate>(job: EmailJob<T>): Promise<void> {
    // jobId = the key: adding the same email twice keeps ONE job.
    await this.queue.add('send', job, { jobId: toJobId(job.key) });
  }
}
