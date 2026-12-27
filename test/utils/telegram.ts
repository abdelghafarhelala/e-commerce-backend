// Import this BEFORE test-app: settings are read when the app is imported.
// Nobody's bot; the tests replace what sends.
process.env.TELEGRAM_BOT_TOKEN = `123456789:${'t'.repeat(35)}`;
process.env.TELEGRAM_CHAT_ID = '-100123';
