import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { EMAIL_SENDER } from './email-sender';
import { EmailLog, EmailLogSchema } from './email-log.schema';
import { EmailProcessor } from './email.processor';
import { EmailsService } from './emails.service';
import { FakeEmailSender } from './fake-email.sender';
import { SmtpEmailSender } from './smtp-email.sender';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: EmailLog.name, schema: EmailLogSchema },
    ]),
  ],
  providers: [
    {
      provide: EMAIL_SENDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.get('EMAIL_TRANSPORT') === 'fake'
          ? new FakeEmailSender()
          : new SmtpEmailSender(
              config.getOrThrow('SMTP_URL'),
              config.getOrThrow('EMAIL_FROM'),
            ),
    },
    EmailsService,
    EmailProcessor,
  ],
  exports: [EmailsService, EMAIL_SENDER],
})
export class EmailsModule {}
