import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../users/schemas/user.schema';
import { AdminAlertsService } from './admin-alerts.service';
import { BrevoEmailSender } from './brevo-email.sender';
import { EMAIL_SENDER, type EmailSender } from './email-sender';
import { EmailLog, EmailLogSchema } from './email-log.schema';
import { EmailProcessor } from './email.processor';
import { EmailsService } from './emails.service';
import { FakeEmailSender } from './fake-email.sender';
import { OrderLinksService } from './order-links.service';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { SmtpEmailSender } from './smtp-email.sender';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: EmailLog.name, schema: EmailLogSchema },
      { name: User.name, schema: UserSchema },
      { name: Order.name, schema: OrderSchema },
    ]),
  ],
  providers: [
    {
      provide: EMAIL_SENDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService): EmailSender => {
        switch (config.get<string>('EMAIL_TRANSPORT')) {
          case 'fake':
            return new FakeEmailSender();
          case 'brevo':
            return new BrevoEmailSender({
              apiKey: config.getOrThrow('BREVO_API_KEY'),
              from: config.getOrThrow('EMAIL_FROM'),
            });
          default:
            return new SmtpEmailSender(
              config.getOrThrow('SMTP_URL'),
              config.getOrThrow('EMAIL_FROM'),
            );
        }
      },
    },
    EmailsService,
    EmailProcessor,
    OrderLinksService,
    AdminAlertsService,
  ],
  exports: [EmailsService, EMAIL_SENDER, AdminAlertsService],
})
export class EmailsModule {}
