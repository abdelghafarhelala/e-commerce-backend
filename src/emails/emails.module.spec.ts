import { ConfigService } from '@nestjs/config';
import { BrevoEmailSender } from './brevo-email.sender';
import { EMAIL_SENDER, type EmailSender } from './email-sender';
import { EmailsModule } from './emails.module';
import { FakeEmailSender } from './fake-email.sender';
import { SmtpEmailSender } from './smtp-email.sender';

/** EMAIL_TRANSPORT decides how emails leave the app. */
describe('EmailsModule: which sender', () => {
  const providers = Reflect.getMetadata('providers', EmailsModule) as {
    provide?: unknown;
    useFactory: (config: ConfigService) => EmailSender;
  }[];
  const { useFactory } = providers.find((p) => p.provide === EMAIL_SENDER)!;

  it.each([
    ['smtp', SmtpEmailSender],
    ['brevo', BrevoEmailSender],
    ['fake', FakeEmailSender],
  ])('%s', (transport, expected) => {
    const config = new ConfigService({
      EMAIL_TRANSPORT: transport,
      EMAIL_FROM: 'Shop <shop@example.com>',
      SMTP_URL: 'smtp://localhost:1025',
      BREVO_API_KEY: 'xkeysib-test',
    });
    expect(useFactory(config)).toBeInstanceOf(expected);
  });
});
