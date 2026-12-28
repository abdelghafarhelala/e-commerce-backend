import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { PaymentAttemptsService } from './payment-attempts.service';
import { PAYMENT_PROVIDER, PaymentProvider } from './payment-provider';
import { FakePaymentProvider } from './providers/fake.provider';
import { PaymobPaymentProvider } from './providers/paymob.provider';
import { Payment, PaymentSchema } from './schemas/payment.schema';
import {
  WebhookEvent,
  WebhookEventSchema,
} from './schemas/webhook-event.schema';

const models = MongooseModule.forFeature([
  { name: Payment.name, schema: PaymentSchema },
  { name: WebhookEvent.name, schema: WebhookEventSchema },
]);

/**
 * Knows HOW to talk to the payment provider. It does not know what a payment
 * means for an order: that's the orders module (dependencies point one way).
 */
@Module({
  imports: [models],
  providers: [
    {
      provide: PAYMENT_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService): PaymentProvider => {
        const publicUrl = config.getOrThrow<string>('APP_PUBLIC_URL');
        const page = config.get<string>('PAYMENT_RETURN_URL');
        const returnUrl = (orderNumber: string) =>
          page
            ? `${page}?order=${encodeURIComponent(orderNumber)}`
            : `${publicUrl}/payments/return`;
        if (config.get<string>('PAYMENT_PROVIDER') === 'paymob') {
          return new PaymobPaymentProvider({
            secretKey: config.getOrThrow('PAYMOB_SECRET_KEY'),
            publicKey: config.getOrThrow('PAYMOB_PUBLIC_KEY'),
            apiKey: config.getOrThrow('PAYMOB_API_KEY'),
            hmacSecret: config.getOrThrow('PAYMOB_HMAC_SECRET'),
            cardIntegrationId: Number(
              config.getOrThrow('PAYMOB_CARD_INTEGRATION_ID'),
            ),
            walletIntegrationId:
              Number(config.get('PAYMOB_WALLET_INTEGRATION_ID')) || null,
            baseUrl: config.getOrThrow('PAYMOB_BASE_URL'),
            publicUrl,
            returnUrl,
            deadlineMinutes: Number(
              config.getOrThrow('PAYMENT_DEADLINE_MINUTES'),
            ),
          });
        }
        return new FakePaymentProvider({
          webhookSecret: config.getOrThrow('FAKE_PAYMENT_WEBHOOK_SECRET'),
          publicUrl,
        });
      },
    },
    PaymentAttemptsService,
  ],
  exports: [PAYMENT_PROVIDER, PaymentAttemptsService, models],
})
export class PaymentsModule {}
