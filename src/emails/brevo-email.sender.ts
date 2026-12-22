import { EmailMessage, EmailSender, PermanentEmailError } from './email-sender';

/** Brevo's 400 codes that say "this email is wrong": the same on every try. */
const PERMANENT_CODES = new Set(['invalid_parameter', 'missing_parameter']);

export interface BrevoOptions {
  /** xkeysib-... (Brevo: SMTP & API > API keys). Not the SMTP key. */
  apiKey: string;
  /** EMAIL_FROM: `Shop <shop@example.com>` or just the address. */
  from: string;
  /** Replaced in tests. */
  baseUrl?: string;
}

/**
 * Sends through Brevo's web API (HTTPS) instead of SMTP, for hosts that
 * block email ports (Railway's free plans block SMTP completely).
 * https://developers.brevo.com/reference/sendtransacemail
 */
export class BrevoEmailSender implements EmailSender {
  private readonly from: { name?: string; email: string };

  constructor(private readonly opts: BrevoOptions) {
    this.from = parseAddress(opts.from);
  }

  async send(message: EmailMessage): Promise<void> {
    const baseUrl = this.opts.baseUrl ?? 'https://api.brevo.com/v3';
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/smtp/email`, {
        method: 'POST',
        headers: {
          'api-key': this.opts.apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          sender: this.from,
          to: [{ email: message.to }],
          subject: message.subject,
          textContent: message.text,
          htmlContent: message.html,
        }),
        // Never wait forever on a provider.
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new Error(`brevo unreachable: ${String(error)}`);
    }
    if (res.ok) {
      await res.body?.cancel(); // not needed: free the connection
      return;
    }
    // Only Brevo's error code, never its message: it may echo the address.
    const code = await res
      .json()
      .then((body: { code?: string }) => body?.code ?? '')
      .catch(() => '');
    const text = `brevo answered ${res.status} ${code}`.trim();
    // Everything else (wrong key, no credits left, too many requests, Brevo
    // down) can be fixed without changing the email: the queue retries.
    if (res.status === 400 && PERMANENT_CODES.has(code)) {
      throw new PermanentEmailError(text);
    }
    throw new Error(text);
  }
}

/** `"Shop" <a@b.c>`, `Shop <a@b.c>`, `<a@b.c>` or `a@b.c`. */
function parseAddress(from: string): { name?: string; email: string } {
  const match = /^(.*)<([^<>]+)>$/.exec(from.trim());
  const email = (match ? match[2] : from).trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw new Error('EMAIL_FROM must be like: Shop <shop@example.com>');
  }
  const name = match?.[1].trim().replace(/^"(.*)"$/, '$1');
  return name ? { name, email } : { email };
}
