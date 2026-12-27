import { Injectable } from '@nestjs/common';
import { AdminAlertsService } from '../emails/admin-alerts.service';
import { EmailsService } from '../emails/emails.service';
import type { StaffNews, StaffNotifier } from './staff-notifier';

/** An email to ADMIN_ALERT_EMAILS, or to every admin. */
@Injectable()
export class EmailStaffNotifier implements StaffNotifier {
  constructor(
    private readonly emails: EmailsService,
    private readonly adminAlerts: AdminAlertsService,
  ) {}

  async tell({ template, id, params }: StaffNews): Promise<void> {
    for (const to of await this.adminAlerts.recipients()) {
      await this.emails.enqueue({
        key: `${template}:${id}:${to}`,
        to,
        template,
        params,
      });
    }
  }
}
