/** Telegram refuses a longer message. */
const MOST = 4096;

export interface TelegramOptions {
  /** From @BotFather. A secret: whoever has it can write as the bot. */
  token: string;
  /** Who hears it: one person, or a group (starts with "-"). */
  chatId: string;
  /** Replaced in tests. */
  baseUrl?: string;
}

/** https://core.telegram.org/bots/api#sendmessage */
export class TelegramClient {
  constructor(private readonly options: TelegramOptions) {}

  /** Plain text, so nothing in a product's name can break it. */
  async send(text: string): Promise<void> {
    const {
      token,
      chatId,
      baseUrl = 'https://api.telegram.org',
    } = this.options;
    let res: Response;
    try {
      // The token is in the address: never write this address anywhere.
      res = await fetch(`${baseUrl}/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: text.slice(0, MOST),
          link_preview_options: { is_disabled: true },
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      const why = error instanceof Error ? error.name : 'unknown';
      throw new Error(`telegram unreachable: ${why}`);
    }
    if (res.ok) {
      await res.body?.cancel();
      return;
    }
    const why = await res
      .json()
      .then((body: { description?: string }) => body?.description ?? '')
      .catch(() => '');
    throw new Error(`telegram answered ${res.status} ${why}`.trim());
  }
}
