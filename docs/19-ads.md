# 19. Ready for a small ads test

What must be true before paid visitors arrive, and how to switch each thing on.

## 1. A new, empty database

The old database holds invented products (`npm run seed`). It stays as it is. The real shop gets a new one, so invented and real orders never mix.

1. Copy [`shop.env.example`](../shop.env.example) to `.env.shop` and fill in the address of the **new** database (in Atlas: the same address, with another name after the `/`), and an email and a long password for your login.
2. With Docker running (`npm run db:up`):

   ```bash
   npm run shop:prepare
   ```

   It adds one admin, the categories, and the lists of sizes and colors. It **deletes nothing**, and stops if the database has orders, products, categories or accounts.
3. In Railway, change `MONGO_URI` to the new address. To go back, put the old one back.
4. Log in to the dashboard. Fill in the shop's settings and the delivery prices: they are stored in the database, so the new one has none. Then add the products.

Redis keeps answers for some minutes: after the change, empty it, or wait 10 minutes before you look.

### The seed can't wipe a shop

`npm run seed` deletes products, categories and accounts before it fills them in. [`seed-guard.ts`](../src/database/seed-guard.ts) stops it when the database has:

- any order;
- a product, category or account and no `seed_marks` document (then the seed didn't make them);
- a product the seed didn't make, or one of its own that somebody changed;
- an account that isn't an admin or `...@example.com`.

## 2. Backups: before the first real customer

**Check this yourself, in Atlas.** The free plan (M0) has **no backups**. Without one, a mistake loses real orders for good. Either move to a plan with backups (Flex or M10), or make a copy every day with `mongodump` and keep it in a safe place: it has names, mobiles and addresses in it. Then try to restore one. A backup nobody has restored is only a hope.

## 3. News of a new order

Each order that must be packed sends an email to `ADMIN_ALERT_EMAILS` (empty: every admin). A cash order at once, a paid one when the money is here. The subject has the amount, the governorate and the number, so a phone's notification says enough. No name, mobile or address of the customer.

`DASHBOARD_URL` makes the link in it. For a sound on your phone: turn on notifications for this sender in your email app.

### On Telegram too

Free, and it makes a sound on your phone. Three kinds of news go there, always together with the email: a **new order**, an **exchange or return** somebody asks for, and a **refund** you must send. Low stock and the daily report stay emails only.

A *bot* is an account that a program writes with. You make one, and tell our server its *token* (its password).

1. **Make the bot.** In Telegram, search for **@BotFather** (with the blue check mark) and send `/newbot`. Give it a name, then a username that ends in `bot`. It answers with the token, like `123456789:AA...`.

   **Keep the token secret:** whoever has it can write as your bot. Not in a chat, a screenshot or git. If it leaks, send `/revoke` to @BotFather and use the new one.
2. **Say hello to it.** A bot can't write to you first. Open your bot and press **Start**. For you and a partner: make a group, add the bot, and send `/start@your_bot_username` in the group.
3. **Find the chat's number.** In an Incognito window, open this address, with your token in it:

   `https://api.telegram.org/bot<TOKEN>/getUpdates`

   Look for `"chat":{"id":123456789`. That number is the chat ID. A group's starts with `-`: copy the minus too. If it says `"result":[]`, send the bot another message and open the page again.
4. **In Railway > Variables**, add both, then deploy:

   | Name | Value |
   |---|---|
   | `TELEGRAM_BOT_TOKEN` | the token |
   | `TELEGRAM_CHAT_ID` | the number |

   With a token but no chat ID, or a wrongly typed one, the new version doesn't start, and the log says which setting is wrong. To switch Telegram off, delete both.
5. **Place a cash test order.** The message comes within some seconds. Then cancel the order.

**Nothing came?** The email still comes. In the dashboard's failed jobs, `telegram answered 401` means a wrong token, `chat not found` a wrong number or no **Start**, and `bot was kicked` that it isn't in the group any more. When Telegram turns your group into a "supergroup", its number changes: do step 3 again.

**WhatsApp later:** a class with the one method of [`StaffNotifier`](../src/staff-news/staff-notifier.ts), and one line in [`jobs.module.ts`](../src/jobs/jobs.module.ts). All of them are told, also when one of them fails; the failed job is tried again, so a notifier must not send the same news twice.

## 4. Only cash

`CARD_PAYMENTS=false` (also the default): the backend refuses new card orders (`409 CARD_PAYMENTS_OFF`), and `GET /store/settings` tells the website with `cardPayments: false`, which then shows no word about cards, wallets or Fawry. An old order that waits for its payment can still be paid. Set it to `true` when real money can arrive.

## 5. The pixels

They belong to the website: see "Ads" in its README.
