import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { TelegramClient } from './telegram.client';

/** A pretend Telegram on this machine: real HTTP, no real message. */
describe('TelegramClient', () => {
  const token = `123456789:${'a'.repeat(35)}`;
  let server: Server;
  let baseUrl: string;
  let answer: { status: number; body: string };
  let received: { url?: string; body: Record<string, unknown> }[];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      req.on('end', () => {
        received.push({
          url: req.url,
          body: JSON.parse(raw) as Record<string, unknown>,
        });
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(answer.body);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    received = [];
    answer = { status: 200, body: '{"ok":true}' };
  });

  const client = (url = baseUrl) =>
    new TelegramClient({ token, chatId: '-1001234', baseUrl: url });
  const failure = async (one: TelegramClient) => {
    try {
      await one.send('hello');
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('it did not fail');
  };

  it('sends plain text to the chat, without a preview of the link', async () => {
    await client().send('2 x <b>Pajamas</b> & socks_');
    expect(received).toEqual([
      {
        url: `/bot${token}/sendMessage`,
        body: {
          chat_id: '-1001234',
          text: '2 x <b>Pajamas</b> & socks_',
          link_preview_options: { is_disabled: true },
        },
      },
    ]);
  });

  it('a very long one is cut: Telegram refuses more than 4096', async () => {
    await client().send('x'.repeat(9000));
    expect(String(received[0].body.text)).toHaveLength(4096);
  });

  it("says why it failed, never the token (it's in the address)", async () => {
    answer = {
      status: 400,
      body: '{"ok":false,"description":"Bad Request: chat not found"}',
    };
    const refused = await failure(client());
    expect(refused).toBe('telegram answered 400 Bad Request: chat not found');
    answer = { status: 502, body: '<html>' };
    expect(await failure(client())).toBe('telegram answered 502');
    const down = await failure(client('http://127.0.0.1:1'));
    expect(down).toContain('telegram unreachable');
    expect(refused + down).not.toContain(token);
  });
});
