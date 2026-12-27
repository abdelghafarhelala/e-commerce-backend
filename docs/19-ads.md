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

**WhatsApp or Telegram later:** a class with the one method of [`StaffNotifier`](../src/staff-news/staff-notifier.ts), and one line in [`jobs.module.ts`](../src/jobs/jobs.module.ts). All of them are told, also when one of them fails; the failed job is tried again, so a notifier must not send the same order number twice.

## 4. Only cash

`CARD_PAYMENTS=false` (also the default): the backend refuses new card orders (`409 CARD_PAYMENTS_OFF`), and `GET /store/settings` tells the website with `cardPayments: false`, which then shows no word about cards or Fawry. An old order that waits for its payment can still be paid. Set it to `true` when real money can arrive.

## 5. The pixels

They belong to the website: see "Ads" in its README.
