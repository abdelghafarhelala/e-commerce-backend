import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  type RawBodyRequest,
  Req,
  UnauthorizedException,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import {
  InvalidWebhookSignatureError,
  PAYMENT_PROVIDER,
  type PaymentEvent,
  type PaymentProvider,
} from '../payments/payment-provider';
import { PaymentEventsService } from './payment-events.service';
import { PaymentJobsService } from './payment-jobs.service';

/**
 * PUBLIC endpoints (the provider has no JWT). Trust comes only from the
 * signature, checked over the exact bytes received (main.ts creates the app
 * with rawBody: true; so does the test app). News without one we can check is
 * never believed: it only makes us ask the provider.
 */
@ApiTags('payments')
// Saved in the Paymob and XPay dashboards (webhooks) and in payment sessions
// already started (the return page): never versioned (Phase 11).
@Controller({ path: 'payments', version: VERSION_NEUTRAL })
// The provider sends bursts from a few IPs (a sale = many webhooks): a limit
// would drop real payments. Fake ones are refused by the signature check, and hints
// have their own limit (askNow).
@SkipThrottle()
export class PaymentWebhooksController {
  constructor(
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly events: PaymentEventsService,
    private readonly jobs: PaymentJobsService,
  ) {}

  @Post('webhooks/:provider')
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  @ResponseMessage('received')
  async receive(
    @Param('provider') name: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    if (name !== this.provider.name) {
      throw new NotFoundException();
    }
    if (!req.rawBody) {
      // A setup bug, not the provider's fault: the app lost the raw bytes.
      throw new BadRequestException('raw body missing');
    }
    const webhook = {
      rawBody: req.rawBody,
      query: req.query as Record<string, string | undefined>,
      headers: req.headers,
    };
    const hinted = this.provider.hintIn?.(webhook);
    if (hinted) {
      await this.jobs.askNow(hinted);
      // The same answer to a true and a false one: it tells nobody anything.
      return { result: 'asked' };
    }
    const payload = readPayload(req.rawBody);
    let event: PaymentEvent | null;
    try {
      event = this.provider.parseWebhook(webhook);
    } catch (error) {
      if (error instanceof InvalidWebhookSignatureError) {
        await this.events.recordRejected(name, payload, error.message);
        throw new UnauthorizedException('invalid signature');
      }
      throw error;
    }
    if (!event) {
      return { result: 'ignored' }; // genuine, but a type we don't use
    }
    // 200 for duplicates and ignored events too: anything else makes the
    // provider retry (and eventually disable our endpoint).
    const outcome = await this.events.handle(name, event, payload);
    return { result: outcome.result };
  }

  /**
   * Where the provider sends the customer's BROWSER after paying. Its query
   * string (?success=true...) is typed by whoever holds the browser, so it
   * changes nothing: the app shows "Checking your payment..." and polls
   * GET /orders/:orderNumber until paymentStatus changes.
   */
  @Get('return')
  @ResponseMessage('checking your payment')
  paymentReturn() {
    return { status: 'checking' };
  }
}

function readPayload(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return { unparsable: raw.toString('utf8').slice(0, 2000) };
  }
}
