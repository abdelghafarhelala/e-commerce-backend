import { createTransport, type Transporter } from 'nodemailer';
import { EmailMessage, EmailSender, PermanentEmailError } from './email-sender';

/** Real sending over SMTP (Mailpit locally, a provider in production). */
export class SmtpEmailSender implements EmailSender {
  private readonly transport: Transporter;

  constructor(
    url: string,
    private readonly from: string,
  ) {
    this.transport = createTransport(url);
  }

  async send(message: EmailMessage): Promise<void> {
    try {
      await this.transport.sendMail({ from: this.from, ...message });
    } catch (error) {
      // SMTP 5xx = "never going to work" (unknown mailbox, rejected address).
      // 4xx and network errors are temporary: let the queue retry them.
      const code = (error as { responseCode?: number }).responseCode;
      if (code && code >= 500 && code < 600) {
        throw new PermanentEmailError(String(error));
      }
      throw error;
    }
  }
}
