import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BrevoEmailSender } from './brevo-email.sender';
import { PermanentEmailError } from './email-sender';

/** A pretend Brevo on this machine: real HTTP, no real email. */
describe('BrevoEmailSender', () => {
  const API_KEY = 'xkeysib-test';
  const message = {
    to: 'sara@example.com',
    subject: 'Confirm your email',
    text: 'Hello',
    html: '<p>Hello</p>',
  };

  let server: Server;
  let baseUrl: string;
  let answer: { status: number; body: string };
  let received: {
    method?: string;
    url?: string;
    headers: IncomingHttpHeaders;
    body: unknown;
  }[];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: JSON.parse(raw),
        });
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(answer.body);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v3`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    received = [];
    answer = { status: 201, body: '{"messageId":"<1@relay>"}' };
  });

  const sender = (from = 'Shop Staging <shop@example.com>') =>
    new BrevoEmailSender({ apiKey: API_KEY, from, baseUrl });

  const failure = async (): Promise<Error> => {
    try {
      await sender().send(message);
    } catch (error) {
      return error as Error;
    }
    throw new Error('expected send() to fail');
  };

  it('posts the email to Brevo, with the key in the api-key header', async () => {
    await sender().send(message);

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      method: 'POST',
      url: '/v3/smtp/email',
      headers: { 'api-key': API_KEY, 'content-type': 'application/json' },
      body: {
        sender: { name: 'Shop Staging', email: 'shop@example.com' },
        to: [{ email: 'sara@example.com' }],
        subject: 'Confirm your email',
        textContent: 'Hello',
        htmlContent: '<p>Hello</p>',
      },
    });
  });

  it.each([
    ['shop@example.com', { email: 'shop@example.com' }],
    ['<shop@example.com>', { email: 'shop@example.com' }],
    [
      '"Shop, Staging" <shop@example.com>',
      { name: 'Shop, Staging', email: 'shop@example.com' },
    ],
  ])('understands the sender %s', async (from, expected) => {
    await sender(from).send(message);
    expect((received[0].body as { sender: unknown }).sender).toEqual(expected);
  });

  it('refuses a sender without an address, when the app starts', () => {
    expect(() => sender('Shop Staging')).toThrow('EMAIL_FROM');
  });

  it.each(['invalid_parameter', 'missing_parameter'])(
    '400 %s: retrying never helps',
    async (code) => {
      answer = { status: 400, body: JSON.stringify({ code }) };
      expect(await failure()).toBeInstanceOf(PermanentEmailError);
    },
  );

  // A wrong key, used-up credits or a busy Brevo can be fixed: keep trying.
  it.each([
    [400, 'not_enough_credits'],
    [401, 'unauthorized'],
    [402, 'not_enough_credits'],
    [429, 'too_many_requests'],
    [500, 'internal'],
  ])('%i %s: temporary, the queue retries', async (status, code) => {
    answer = { status, body: JSON.stringify({ code }) };
    const error = await failure();
    expect(error).not.toBeInstanceOf(PermanentEmailError);
    expect(error.message).toContain(`${status} ${code}`);
  });

  it('an error never shows the key or what Brevo echoes back', async () => {
    answer = {
      status: 400,
      body: JSON.stringify({
        code: 'invalid_parameter',
        message: 'sara@example.com is not valid',
      }),
    };
    const { message: text } = await failure();
    expect(text).not.toContain(API_KEY);
    expect(text).not.toContain('sara@example.com');
  });

  it('an answer that is not JSON is still a clear, temporary error', async () => {
    answer = { status: 502, body: '<html>Bad gateway</html>' };
    const error = await failure();
    expect(error).not.toBeInstanceOf(PermanentEmailError);
    expect(error.message).toContain('502');
  });

  it('Brevo unreachable: temporary', async () => {
    const offline = new BrevoEmailSender({
      apiKey: API_KEY,
      from: 'shop@example.com',
      baseUrl: 'http://127.0.0.1:1/v3',
    });
    await expect(offline.send(message)).rejects.toThrow('brevo unreachable');
    await expect(offline.send(message)).rejects.not.toBeInstanceOf(
      PermanentEmailError,
    );
  });
});
