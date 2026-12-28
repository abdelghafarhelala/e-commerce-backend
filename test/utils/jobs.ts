import { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { FakeEmailSender } from '../../src/emails/fake-email.sender';
import { EMAIL_SENDER } from '../../src/emails/email-sender';
import { ALL_QUEUES, type QueueName } from '../../src/jobs/queues';

export const queueOf = (app: INestApplication, name: QueueName) =>
  app.get<Queue>(getQueueToken(name));

export const fakeEmails = (app: INestApplication) =>
  app.get<FakeEmailSender>(EMAIL_SENDER);

/** What customers got: without the emails to the staff. */
export const customerEmails = (app: INestApplication) =>
  fakeEmails(app).sent.filter(
    ({ to }) => to !== process.env.ADMIN_ALERT_EMAILS,
  );

/** Empties every queue (jobs, schedulers, history). */
export async function resetQueues(app: INestApplication): Promise<void> {
  await Promise.all(
    ALL_QUEUES.map((name) => queueOf(app, name).obliterate({ force: true })),
  );
}

/**
 * Waits until no queue has work left (waiting, active, delayed retries...).
 * Jobs add other jobs (event -> email), so it must be quiet twice in a row.
 */
export async function drainQueues(
  app: INestApplication,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let quietChecks = 0;
  while (quietChecks < 2) {
    if (Date.now() > deadline) {
      throw new Error('queues did not drain in time');
    }
    const counts = await Promise.all(
      ALL_QUEUES.map((name) =>
        queueOf(app, name).getJobCounts(
          'waiting',
          'active',
          'delayed',
          'prioritized',
        ),
      ),
    );
    const busy = counts.some((c) => Object.values(c).some((n) => n > 0));
    quietChecks = busy ? 0 : quietChecks + 1;
    await new Promise((r) => setTimeout(r, 25));
  }
}
