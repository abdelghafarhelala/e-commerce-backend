export const EMAIL_SENDER = Symbol('EMAIL_SENDER');

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Port: how emails leave the app (SMTP, an API like SES, or a fake). */
export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/** Retrying can't fix it (mailbox doesn't exist, address rejected...). */
export class PermanentEmailError extends Error {
  override name = 'PermanentEmailError';
}
