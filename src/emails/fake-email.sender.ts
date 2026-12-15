import { EmailMessage, EmailSender } from './email-sender';

/** Keeps emails in memory. Tests read `sent` and can make sending fail. */
export class FakeEmailSender implements EmailSender {
  sent: EmailMessage[] = [];
  attempts = 0;
  private failures: Error[] = [];
  private delayMs = 0;

  async send(message: EmailMessage): Promise<void> {
    this.attempts++;
    if (this.delayMs) {
      await new Promise((r) => setTimeout(r, this.delayMs));
    }
    const failure = this.failures.shift();
    if (failure) {
      throw failure;
    }
    this.sent.push(message);
  }

  /** The next `times` sends throw `error`. */
  failNext(times: number, error: Error = new Error('SMTP timeout')) {
    this.failures.push(...Array.from({ length: times }, () => error));
  }

  slowDown(ms: number) {
    this.delayMs = ms;
  }

  reset() {
    this.sent = [];
    this.attempts = 0;
    this.failures = [];
    this.delayMs = 0;
  }
}
