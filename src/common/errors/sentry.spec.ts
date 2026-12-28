import type { ErrorEvent } from '@sentry/nestjs';
import { initSentry, scrub } from './sentry';

describe('Sentry setup', () => {
  it('is off without SENTRY_DSN', () => {
    expect(initSentry({})).toBe(false);
    expect(initSentry({ SENTRY_DSN: '' })).toBe(false);
  });

  it("scrub: hides the Telegram bot's token in the addresses we called", () => {
    const event = scrub({
      type: undefined,
      breadcrumbs: [
        { data: { url: `https://api.telegram.org/bot12:AA-b_c/sendMessage` } },
        { message: 'no address' },
      ],
    });
    expect(event.breadcrumbs?.[0].data?.url).toBe(
      'https://api.telegram.org/bot[Redacted]/sendMessage',
    );
  });

  it('scrub: hides secret headers, drops cookies and bodies, keeps only the user id', () => {
    const event = scrub({
      type: undefined,
      request: {
        url: 'https://api.shop.test/orders?token=abc&page=2',
        query_string: 'token=abc&page=2',
        headers: { Authorization: 'Bearer x.y.z', 'user-agent': 'app/1.0' },
        cookies: { session: 's' },
        data: { password: 'hunter2' },
      },
      user: { id: 'u1', email: 'a@b.c', ip_address: '1.2.3.4' },
    });

    expect(event.request).toEqual({
      url: 'https://api.shop.test/orders?token=[Redacted]&page=2',
      query_string: 'token=[Redacted]&page=2',
      headers: { Authorization: '[Redacted]', 'user-agent': 'app/1.0' },
    });
    expect(event.user).toEqual({ id: 'u1' });
  });
});
