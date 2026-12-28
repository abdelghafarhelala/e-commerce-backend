import { Model } from 'mongoose';
import type { EmailLogDocument } from '../emails/email-log.schema';
import { renderEmail } from '../emails/templates';
import type { StaffNews, StaffNotifier } from './staff-notifier';
import type { TelegramClient } from './telegram.client';

/** The same words as the email, as a message on the phone. */
export class TelegramStaffNotifier implements StaffNotifier {
  constructor(
    private readonly telegram: TelegramClient,
    /** Remembers what was sent, like for emails: a job can run twice. */
    private readonly log: Model<EmailLogDocument>,
  ) {}

  async tell({ template, id, params }: StaffNews): Promise<void> {
    const key = `telegram:${template}:${id}`;
    if (await this.log.exists({ key })) return;
    const { subject, text } = renderEmail(template, params);
    await this.telegram.send(`${subject}\n\n${text}`);
    await this.log.updateOne(
      { key },
      { $setOnInsert: { to: 'telegram', template, sentAt: new Date() } },
      { upsert: true },
    );
  }
}
