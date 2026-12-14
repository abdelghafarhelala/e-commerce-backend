# Phase 4: Online payments

> Part of the [Backend Learning Roadmap](./ROADMAP.md). Needs [Phase 3](./phase-3-orders-checkout.md) merged: payments plug into its checkout transaction, idempotency keys, order state machine and stock movements.

## Why we need this phase

Until now, money changed hands at the door (Cash on Delivery). Online payment adds a **third party** to every order: the payment provider (Paymob in Egypt, Stripe elsewhere). The provider tells you what happened **later, by calling you** (a **webhook**). That one fact creates most of the hard problems in backend work: things arrive **late**, **twice**, **out of order**, **from strangers pretending to be the provider**, or **not at all**.

| Problem | What goes wrong in real life | What we do |
|---|---|---|
| The customer closes the app after paying | Your "payment success" page never loads, so the order is never marked paid, although the money was taken | **Webhooks are the source of truth**, not the redirect |
| Anyone can call your webhook URL | A fake `{"success": true}` marks orders as paid for free | Verify the provider's **HMAC signature** on every webhook |
| The provider sends the same webhook 3 times | The order is "paid" 3 times; 3 confirmation emails; stock logic runs 3 times | Store each event id with a **unique index**: process once |
| Webhooks arrive out of order | "pending" arrives after "succeeded" and moves the order **back** | A **state machine for payments** too: never move backwards |
| Paid amount ≠ order total | A tampered request pays 1 EGP for a 1,000 EGP order | Check **amount, currency and order** before marking paid |
| The webhook never arrives | Your server was down, or the provider had an outage | **Reconciliation**: ask the provider for the status of stuck payments |
| Stock reserved, but the customer never pays | Items are blocked forever; real buyers see "out of stock" | A **payment deadline** that releases the stock |
| Payment succeeds **after** the deadline released the stock | You took money for items you may no longer have | A written **late-payment** rule: re-reserve, or refund |
| "Paid" + "send email" + "tell the warehouse" | The DB update succeeds and the email call fails (or the opposite) | **Transactional outbox**: record the event in the same transaction |
| Card numbers | Storing or even receiving card data puts you under **PCI DSS** rules | Cards are typed **only on the provider's page**; you never see them |

**Scope:** card payments through a provider's **hosted checkout** (the card form lives on the provider's page, not in your app). COD keeps working. Refunds are the last step. Sending the actual emails is Phase 5: here we only **record** that they must be sent.

---

## Order of work

```
Step 0  Branch, sandbox account, tunnel, config          ~half day
Step 1  The provider abstraction (and a fake provider)   ~half day
Step 2  Data model: payments and webhook events          ~half day
Step 3  Checkout with online payment (reserve stock)     ~1 day
Step 4  The webhook endpoint (raw body + signature)      ~1 day
Step 5  Processing events (idempotent, ordered, checked) ~1 day
Step 6  Payment deadline and late payments               ~1 day
Step 7  Reconciliation (when webhooks never come)        ~half day
Step 8  Transactional outbox                             ~half day
Step 9  Refunds                                          ~1 day
```

Same rule as always: **test first, watch it fail, then make it pass.** All automated tests use the **fake provider**. Tests never call the real Paymob.

---

## Step 0: Branch, sandbox account, tunnel, config

```bash
git checkout master && git pull
git checkout -b phase-4/payments
npm run db:up && npm run test:e2e     # all 93 tests green before you start
```

### A sandbox (test mode) account
Create a **Paymob test account** (or Stripe test mode). You'll get API keys and **test cards** that "pay" without real money. Never put live keys in `.env` on your laptop.

### Webhooks need a public URL
The provider must reach your laptop. Use a tunnel:
```bash
cloudflared tunnel --url http://localhost:3001     # or: ngrok http 3001
```
It prints a temporary `https://…` URL. Configure `https://<tunnel>/payments/webhooks/paymob` in the provider dashboard. *The URL changes every time you restart the tunnel. That's a classic "why did webhooks stop?" moment.*

### Config (validated at startup, like Phase 0)
```env
PAYMENT_PROVIDER=fake              # fake | paymob
PAYMENT_DEADLINE_MINUTES=15        # unpaid card orders release stock after this
APP_PUBLIC_URL=https://<tunnel>    # used to build webhook/return URLs
PAYMOB_SECRET_KEY=...
PAYMOB_PUBLIC_KEY=...
PAYMOB_HMAC_SECRET=...
PAYMOB_CARD_INTEGRATION_ID=...
```
Make the `PAYMOB_*` keys **required only when** `PAYMENT_PROVIDER=paymob` (Joi `.when()`). Tests and CI run with `fake` and no secrets.

---

## Step 1: The provider abstraction (ports and adapters)

Don't call Paymob from your order code. Define **what your app needs** as an interface, and write one class per provider:

```ts
export interface PaymentProvider {
  readonly name: 'fake' | 'paymob';

  /** Ask the provider for a payment session for this order. */
  createPayment(input: {
    orderNumber: string;        // your reference, sent to the provider
    amount: number;             // integer minor units (piasters)
    currency: string;           // 'EGP'
    customer: { name: string; email: string; phone: string };
    idempotencyKey: string;     // the provider must not create two sessions
  }): Promise<{ providerRef: string; checkoutUrl: string }>;

  /** Check the signature and turn the provider's payload into OUR event shape. Throws if invalid. */
  parseWebhook(req: { rawBody: Buffer; query: Record<string, string>; headers: Record<string, string> }): PaymentEvent;

  /** Ask the provider directly (reconciliation, Step 7). */
  fetchStatus(providerRef: string): Promise<PaymentEvent | null>;

  refund(input: { providerTransactionId: string; amount: number; idempotencyKey: string }): Promise<void>;
}

export interface PaymentEvent {
  eventId: string;               // unique per event (for deduplication)
  providerRef: string;           // links to our payment attempt
  providerTransactionId: string | null;
  status: 'pending' | 'succeeded' | 'failed' | 'refunded';
  amount: number;                // minor units
  currency: string;
  occurredAt: Date;
}
```

Why bother?
- **Tests run without the network.** `FakePaymentProvider` returns a fake checkout URL and signs fake webhooks with a test secret, so tests can send "the provider says paid" in one line.
- **Provider quirks stay in one file.** Paymob calls amounts `amount_cents`, Stripe calls them `amount`. Your order code only sees `PaymentEvent`.
- **Switching or adding a provider** is a new class, not a rewrite. (This is the **ports and adapters** / hexagonal architecture idea you'll hear about in teams.)

Choose the provider in a Nest factory provider: `{ provide: PAYMENT_PROVIDER, useFactory: (config) => config.get('PAYMENT_PROVIDER') === 'paymob' ? new PaymobProvider(...) : new FakePaymentProvider(...) }`.

### The Paymob adapter (sandbox)
Paymob's current flow is the **Intention API** with **Unified Checkout**. ⚠️ Check Paymob's current docs before coding: providers change field names and endpoints.
- `POST https://accept.paymob.com/v1/intention/` with `Authorization: Token <secret key>` and a body with `amount` (piasters), `currency`, `payment_methods: [<integration id>]`, `items`, `billing_data`, `special_reference: <orderNumber>`, `notification_url`, `redirection_url`. It returns a `client_secret`.
- The customer opens `https://accept.paymob.com/unifiedcheckout/?publicKey=<public key>&clientSecret=<client_secret>`.
- Webhook: the **transaction processed callback** posts the transaction as JSON, with an `hmac` **query parameter**. Paymob's HMAC is SHA-512 over a **fixed list of fields of `obj`, concatenated in a documented order** (`amount_cents`, `created_at`, `currency`, `error_occured`, …, `success`). It does **not** sign the raw body. Stripe, in contrast, signs the **raw body + a timestamp**. *Every provider signs differently. That's exactly why it lives in the adapter.*

Notice that your Phase 1 decision pays off here: amounts are **already integers in piasters**, which is exactly what providers expect.

---

## Step 2: Data model

### Why a separate `payments` collection?
One order can have **several payment attempts**: the first card is declined, the customer retries with another card. Each attempt has its own provider reference and status. So:

```ts
@Schema({ timestamps: true, collection: 'payments' })
export class Payment {
  order: Types.ObjectId;              // ref Order (index)
  orderNumber: string;
  provider: 'fake' | 'paymob';
  providerRef: string;                // intention/session id (unique per provider)
  providerTransactionId: string | null;
  amount: number;                     // integer minor units, copied from the order
  currency: string;
  status: PaymentStatus;              // created | pending | succeeded | failed | expired | refunded
  checkoutUrl: string;
  lastEventAt: Date | null;           // for ordering events (Step 5)
  idempotencyKey: string;             // what we sent to the provider
}
PaymentSchema.index({ provider: 1, providerRef: 1 }, { unique: true });
PaymentSchema.index({ status: 1, createdAt: 1 });   // reconciliation scans (Step 7)
```

### `webhook_events`: keep every webhook, raw
```ts
@Schema({ timestamps: true, collection: 'webhook_events' })
export class WebhookEvent {
  provider: string;
  eventId: string;                    // unique per provider
  payload: Record<string, unknown>;   // exactly what was received (audit, replay, debugging)
  signatureValid: boolean;
  processedAt: Date | null;
  result: 'processed' | 'duplicate' | 'ignored' | 'flagged' | null;
  note: string | null;                // why it was ignored/flagged
}
WebhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
```
When support asks "did Paymob tell us this order was paid?", you can answer with the exact payload and the time. You can also **re-run** processing for an event after fixing a bug.

### Order changes
- New `PaymentMethod.Card = 'card'`.
- New status **`awaiting_payment`**, before `pending`:
  ```
  awaiting_payment ──► pending ──► confirmed ──► …   (paid in time)
         │
         └──► cancelled          (deadline passed / payment failed for good)
  ```
  Add it to the `TRANSITIONS` table from Phase 3. If you kept that table as the single source of truth, this is a small change. That's the payoff of the Phase 3 design.
- New fields: `paymentStatus` (`unpaid | paid | refunded`), `paymentDeadline: Date | null`, `paidAt`.

*In MySQL:* `payments` and `webhook_events` tables with `UNIQUE (provider, provider_ref)` and `UNIQUE (provider, event_id)`; the raw payload in a `JSON` column.

---

## Step 3: Checkout with online payment

`POST /checkout` with `paymentMethod: "card"`:

```
1-5.  Same as Phase 3 (idempotency, address, cart, snapshot, totals, order number)
6.    TRANSACTION (same as Phase 3, but):
        - stock is taken with movement type "reservation" (not "sale" yet)
        - order status = awaiting_payment, paymentDeadline = now + 15 min
        - cart emptied
7.    AFTER COMMIT: provider.createPayment(...) → save a Payment (status: created)
8.    Respond 201: { order, payment: { checkoutUrl } }
```

### Why is the provider call AFTER the transaction?
Two rules from earlier phases meet here:
- **No HTTP calls inside a transaction** (Phase 1): the callback can be **retried**, which would create several payment sessions, and a slow provider would keep the transaction open while holding locks.
- **The order must exist before money can be taken**, so the webhook always finds an order to attach to.

So: commit first, then call the provider. **What if the provider call fails** (timeout, 500)? The order exists, `awaiting_payment`, stock reserved. Respond `201` with `payment: null` and a `PAYMENT_NOT_STARTED` notice, and let the app call:

`POST /orders/:orderNumber/pay` creates a **new attempt** for an `awaiting_payment` order. It's idempotent too (send an `Idempotency-Key`, and pass it on to the provider). If the deadline passes first, the order is released (Step 6).

### Reserve vs sell
Stock is **taken** at checkout (so nobody else buys it while the customer types their card), but recorded as a `reservation`. When payment succeeds, write a `sale` movement with quantity 0 for the ledger, or simply keep the reservation and mark the order paid. Choose one, and **write it down**. If the payment never succeeds, the reservation is **released** (Step 6).

---

## Step 4: The webhook endpoint

```
POST /payments/webhooks/:provider        (public: no JWT)
```

### 4a. The redirect is NOT the truth
After paying, the provider redirects the customer to your `redirection_url` with query parameters like `?success=true&order=…`. **Never mark an order paid from the redirect**: those parameters are in the customer's browser, and anyone can type them. The return page shows "Checking your payment…" and **polls** `GET /orders/:orderNumber` until `paymentStatus` changes. Only the **verified webhook** (or reconciliation) marks it paid.

### 4b. Verify the signature
```ts
const expected = createHmac('sha512', hmacSecret).update(signedString).digest('hex');
const valid =
  expected.length === received.length &&
  timingSafeEqual(Buffer.from(expected), Buffer.from(received));
```
- **`timingSafeEqual`, not `===`.** A normal string comparison stops at the first different character, so an attacker can measure response times to guess the signature one character at a time (a **timing attack**).
- Invalid signature → `401`, and **store** the event with `signatureValid: false` (useful to detect attacks). Process nothing.

### 4c. Raw body (for providers that sign the body)
Stripe signs the **exact bytes** of the body. If Nest parses the JSON first and you re-serialize it, spacing and key order can change and the signature no longer matches. Create the app with `NestFactory.create(AppModule, { rawBody: true })` and read `req.rawBody`. ⚠️ **The test app must be created the same way** (`createNestApplication({ rawBody: true })`), the same lesson as `configureApp()` in Phase 1.

### 4d. Answer fast
Providers wait only a few seconds, then retry, and some disable your endpoint after many failures. **Store the event and answer `200` quickly.** Do the slow work (emails) later, through the outbox (Step 8). Answer `200` for duplicates and ignored events too; otherwise the provider keeps retrying.

---

## Step 5: Processing events (once, in order, and checked)

```
1. INSERT webhook_events { provider, eventId, payload }
     duplicate key (E11000) → already received → 200, stop          ← idempotency
2. Find the Payment by providerRef        (unknown → flag, 200)
3. CHECK: event.amount === payment.amount
          && event.currency === payment.currency
          && payment.orderNumber matches  (mismatch → flag for a human, do NOT mark paid)
4. TRANSACTION:
     a. payment: move status forward only (see the table below)
     b. order: if succeeded → transition awaiting_payment → pending
               (Phase 3's atomic transition with the expected status in the filter)
               paymentStatus = paid, paidAt = event.occurredAt
     c. outbox: { type: 'order.paid', orderNumber }                    (Step 8)
     d. webhook_events.processedAt = now, result = 'processed'
```

### A state machine for payments too
| From | Allowed next |
|---|---|
| `created` | `pending`, `succeeded`, `failed`, `expired` |
| `pending` | `succeeded`, `failed`, `expired` |
| `succeeded` | `refunded` |
| `failed`, `expired`, `refunded` | — |

A `pending` event that arrives **after** `succeeded` is **ignored** (stored with `result: 'ignored', note: 'stale'`). The same pattern as orders: the update's filter contains the expected current status.

### Amount mismatch is not an error you ignore
If the provider says "succeeded, 1.00 EGP" for a 1,000 EGP order, **don't** mark it paid, and **don't** silently drop it either: the customer may really have paid something. Flag it (`result: 'flagged'`), and later surface it to the admin dashboard. A human decides (refund, or ask for the rest).

### Tests (with the fake provider's signed webhooks)
- Valid "succeeded" → order `pending`, `paymentStatus: paid`, one outbox row.
- The **same** event 3 times (also in parallel) → processed once, 1 outbox row.
- Invalid signature → 401, order unchanged, event stored as invalid.
- "pending" after "succeeded" → ignored.
- Wrong amount → flagged, order still `awaiting_payment`.
- Webhook for an unknown `providerRef` → 200, flagged.

---

## Step 6: Payment deadline and late payments

### Releasing unpaid orders
A card order that isn't paid within `PAYMENT_DEADLINE_MINUTES` must give its stock back:
```
find orders { status: awaiting_payment, paymentDeadline < now }
for each: TRANSACTION
   - transition awaiting_payment → cancelled  (reason: 'payment deadline passed')
   - $inc stock back + 'release' movements     (exactly like Phase 3's cancel)
   - payments of this order in created/pending → expired
```
Run it every minute with `@nestjs/schedule` (`@Cron('* * * * *')`). In Phase 5 this moves to a queue (and you'll see why a cron on 3 servers is a problem). Reuse Phase 3's cancel logic. Don't write a second "give stock back" function.

### The late payment (a real, nasty edge case)
1. 10:00 customer opens the card page.
2. 10:15 deadline passes → order cancelled, stock released, and someone else buys the last item.
3. 10:16 the customer finally submits the card → **the provider takes the money** → webhook "succeeded".

Now you have money for an order that's cancelled, and maybe no stock. Write the rule down; for example:
- Try to **re-reserve** the stock (atomic conditional `$inc`, Phase 1). If it works, revive the order: `cancelled → pending` is allowed **only** with `reason: 'late payment'`, through a special transition.
- If there isn't enough stock → **automatic full refund** (Step 9), and record why.
- Either way, the customer gets a clear message (the outbox, Step 8).

Mitigation: make the provider's own session expire **before** your deadline (many providers let you set an expiry), so most late payments can't happen at all. You still need the rule for the ones that slip through.

**Test it:** create a card order, run the release job with the clock moved forward, then send a "succeeded" webhook → the stock is re-reserved, or a refund is requested if the stock is gone.

---

## Step 7: Reconciliation (when webhooks never come)

Webhooks get lost: your server was deploying, the tunnel URL changed, the provider had an incident. Don't hope; **check**:

```
every 5 minutes:
  payments { status: created|pending, createdAt < now - 10 min }
  → provider.fetchStatus(providerRef)
  → if the provider says succeeded/failed: process it through THE SAME code as a webhook (Step 5),
    with eventId = 'reconcile:<providerRef>:<status>'
```
Using the same processing path matters: one place decides what "paid" means, and deduplication still works if the real webhook arrives later.

*This is how real finance systems work:* every night they compare their records with the provider's settlement report, and any difference becomes a ticket for a human.

---

## Step 8: Transactional outbox (no lost side effects)

### The dual-write problem
When an order is paid you must (1) update the database and (2) send an email / notify the warehouse. Two systems, no shared transaction:
- DB first, email fails → paid, but the customer is never told.
- Email first, DB fails → "thanks for paying!", but the order isn't paid.
- Inside the transaction → the email is sent, then the transaction retries or rolls back → wrong or duplicate emails.

### The pattern
Write the **intention** to the database **in the same transaction** as the change:
```ts
// inside the payment transaction (Step 5, 4c)
await outboxModel.create([{ type: 'order.paid', payload: { orderNumber }, status: 'pending' }], { session });
```
A separate worker reads `pending` outbox rows, performs the side effect, and marks them `sent`. If it crashes halfway, it retries, so side effects happen **at least once**. Make them safe to repeat (an email with the order number, deduplicated by outbox id).

For now, just **write** outbox rows and test that exactly one row appears per paid order. In Phase 5 the worker sends them through a real queue (BullMQ).

---

## Step 9: Refunds

`POST /admin/orders/:orderNumber/refund` `{ reason }`, for paid card orders (for example, cancelled by an admin after payment):
1. Transition the order (`→ cancelled` if it isn't already) and return stock (Phase 3 cancel logic, if not already returned).
2. `paymentStatus: refund_pending`; call `provider.refund({ ..., idempotencyKey: 'refund:<orderNumber>' })`.
   - The **idempotency key on the provider call** means a retried refund request never refunds twice. Every serious payment API supports this.
3. The provider's "refunded" webhook (Step 5) → `paymentStatus: refunded`.

Rules to write down: who may refund (admin only), full refunds only in this phase, and a refund is never "done" until the **webhook** confirms it.

---

## Security checklist

- Card data **never** touches your servers (hosted checkout). Never log provider payloads that contain card details; Paymob sends a masked PAN, and even that stays out of normal logs.
- Webhook endpoint: public, but **every** request signature-checked with `timingSafeEqual`.
- Secrets only in `.env` / secret manager; separate **test** and **live** keys; never commit them.
- Amount, currency and order are verified on every success event.
- Admin-only refunds; every refund records who and why (`statusHistory`).

---

## Contract for the Flutter app

- Checkout with `paymentMethod: "card"` → open `payment.checkoutUrl` in a WebView (or the provider's Flutter SDK).
- When the WebView reaches the return URL, **don't trust its query parameters**. Show "Checking your payment…" and poll `GET /orders/:orderNumber` every 2–3 s (up to about a minute) until `paymentStatus` is `paid`, or the status is `cancelled`.
- `payment: null` + `PAYMENT_NOT_STARTED` → offer "Try again" → `POST /orders/:orderNumber/pay` (with an `Idempotency-Key`).
- Show the deadline (`paymentDeadline`) and explain that unpaid orders are released.

---

## Common errors and what they mean

| Error | Cause | Fix |
|---|---|---|
| Webhooks never arrive locally | Tunnel not running, or its URL changed | Restart the tunnel and update the dashboard URL; reconciliation catches the misses |
| Signature never matches (Stripe-style) | The body was parsed and re-serialized | `rawBody: true`, sign/verify the raw bytes |
| Signature never matches (Paymob) | Wrong field order, or booleans stringified differently | Follow the documented field list exactly; add a unit test with a known payload + HMAC from the docs |
| Order marked paid twice / two emails | No dedup on event id | Unique `{ provider, eventId }`, insert first |
| Paid order went back to "awaiting payment" | Out-of-order event applied | Payment state machine; expected status in the filter |
| Orders paid via a fake request | Trusting the redirect or skipping signature checks | Only verified webhooks/reconciliation change payment state |
| Payment sessions created twice | Provider called inside the transaction (retries) or without an idempotency key | Call after commit; pass an idempotency key |
| Stock stuck in unpaid orders | No deadline job | Release job + tests with a moved clock |
| Money taken for a cancelled order | Late payment not handled | Written late-payment rule: re-reserve or refund |
| Webhook endpoint "disabled" by the provider | Slow responses or errors on duplicates | Store + 200 fast; duplicates and ignored events are 200 too |

---

## What actually happened when we built it

1. **The payment state machine needed two "backwards-looking" moves.** The table in Step 5 made `failed` and `expired` final. But the deadline job expires attempts, and then a **late** "succeeded" would have been ignored, while the money was really taken. Same for "card declined, then the customer retried on the same page". So `failed → succeeded` and `expired → succeeded` are allowed. *The provider is the truth about money: never ignore a success.*
2. **The event row is inserted inside the processing transaction, not before it.** If you insert first and processing then crashes, the provider's retry hits the unique index and is treated as a duplicate: the payment is **never** processed. Inside the transaction, a crash rolls the event back too, so the retry works. Five identical webhooks in parallel: one commits, the others get a write conflict, MongoDB's transaction helper retries them, they hit the unique index and answer `duplicate`. Only events that are never processed (bad signature) are stored outside a transaction.
3. **The raw-body lesson happened for real.** Before `rawBody: true`, the webhook test got `400 raw body missing` (our own guard) instead of 200/401. It had to be set in **both** `main.ts` and the test app, the same lesson as `configureApp()` in Phase 1.
4. **The response shape.** Instead of `{ order, payment }`, card and COD checkouts both return the order with two extra fields, `payment` (null for COD) and `notices`. One shape for every payment method, and the Phase 3 tests didn't change.
5. **Paymob has no idempotency key for refunds.** So the guarantee comes from our side: `paid → refund_pending` is atomic, three parallel refund requests make one decision, and a second full refund of the same transaction is refused by Paymob anyway. The fake provider deduplicates by key, like Stripe.
6. **A customer who cancels on purpose and then pays gets a refund, not a revived order.** The guide's late-payment rule only covered the deadline. We look at the last `statusHistory` entry: revive only if the system cancelled it with reason `payment deadline passed`.
7. **Mongo has no savepoints.** Re-reserving stock for a late payment must take all lines or none, but the transaction must survive (it still has to record the payment). So when a line is missing, the code puts back what it took **itself**, inside the same transaction. Nobody else ever sees the intermediate state.
8. **"Paid twice" is a real case.** Two attempts for one order (the app retried with `/pay` before the first webhook arrived), both succeed: the second is `flagged` for a human, with the note "needs a refund".
9. **An import cycle bit us.** `payment-events.service.ts` imported `DEADLINE_REASON` from `payment-jobs.service.ts`, which imports `PaymentEventsService`. Circular imports can make Nest's DI see `undefined`. Shared constants live in `order-state.ts`.
10. **Checked on the real app** (`node dist/main`): bad signature → `401`; a valid signature for an unknown payment → `200 flagged`; the same event again → `200 duplicate`.
11. **We switched to XPay for the real test.** Paymob's newer API keys were disabled on the new account. Because the provider sits behind an interface, XPay was one new file (`xpay.provider.ts`) plus config; checkout, webhooks, jobs and refunds didn't change. Two small interface changes came from reality: `parseWebhook` may return `null` (a genuine event type we don't use), and an event may carry only the provider's transaction id (XPay refund events have no session id).
12. **The real sandbox run** (through a Cloudflare tunnel):
    - A copy-paste mistake (a trailing `.` on the secret key) gave XPay `401`. Asking XPay with and without the dot settled it in one request.
    - **First payment:** XPay sent `checkout.session.completed` with `paymentStatus: "unpaid"` (the 3-D Secure step wasn't finished; the payment intent was `requires_action`). Our rule "fulfil only on `paid`, never on `complete`" kept the order unpaid. Without it, we'd have shipped for free.
    - **Second payment:** signed webhook → order `pending` + `paid`, one `order.paid` outbox row, `paidAt` from the event.
    - **Refund:** admin refund → order `cancelled`, stock `return` movement, `refund_pending`; seconds later XPay's `refund.created` webhook (matched by payment intent) → `refunded` + `order.refunded` outbox row.
    - **The tests had been reading the developer's `.env`.** With `PAYMENT_PROVIDER=xpay` in `.env`, all 141 e2e tests failed on a missing webhook secret. `test/setup-env.ts` now forces the fake provider. *Tests must never depend on someone's local settings.*
13. **The deadline must outlive the provider's payment page.** XPay pages live at least 30 minutes; our deadline was 15. For 15 minutes a customer could pay on an open page for an order we had already released, so every late payment would end in a refund (and a fee). Fix: with `xpay`, the deadline defaults to 31 minutes and anything shorter fails at startup, and the XPay page expires 1 minute before our deadline. *Make the provider's door close before yours, and keep the late-payment rule for whatever still slips through.*
14. **Not done yet:** the Paymob adapter was not run against the sandbox (needs your test account and a tunnel), and `fetchStatus` uses Paymob's transaction-inquiry endpoint, which should be verified there.

## Done checklist

- [x] `PaymentProvider` interface with a fake provider (tests) and a Paymob sandbox adapter; Paymob keys required only when used
- [x] Card checkout: stock reserved, `awaiting_payment` with a deadline, provider called **after** commit, `POST /orders/:n/pay` for retries
- [x] Webhook: signature checked with `timingSafeEqual`; invalid → 401 and stored; raw body available (also in tests)
- [x] Each event processed once (unique event id), also when sent 5× in parallel
- [x] Payment state machine: stale events ignored; amount/currency mismatches flagged, not paid
- [x] Deadline job releases stock (Phase 3 cancel logic reused); late-payment rule written and tested
- [x] Reconciliation job uses the same processing path as webhooks
- [x] Outbox row written in the same transaction as "paid" (exactly one per paid order)
- [x] Admin refund with a provider idempotency key; "refunded" only after the webhook
- [x] Tried end-to-end with a real provider in test mode (XPay) and a test card through the tunnel: paid, then refunded
- [x] `docs/09-payments.md` written
- [ ] Flutter contract shared with the Flutter developer
- [ ] PR merged into `master`

## Concepts you should be able to explain after this phase

### 1. Why webhooks, not redirects, are the source of truth
The redirect happens **in the customer's browser**. Two things go wrong with it:
- **It can be faked.** `https://shop/return?success=true&order=ORD-…` is just a URL. Anyone can type it.
- **It can be lost.** The customer pays, then the phone loses signal, the app is killed, or the WebView is closed before the page loads. The money was taken, but your server never hears about it.

The webhook goes **from the provider's server to yours**, it's **signed**, and the provider **retries it** until you answer 200. So the redirect only says "the customer is back, go and check"; the webhook (or reconciliation) is what changes the payment state.

### 2. HMAC signatures, raw bodies, and why comparisons must be constant-time
- **HMAC** = a hash of the message mixed with a **secret only you and the provider know**: `HMAC-SHA512(secret, message)`. An attacker can't compute a valid signature without the secret, and changing one byte of the message changes the whole signature. So a valid signature proves *who sent it* and *that it wasn't changed*.
- **Raw body:** the signature is computed over **exact bytes**. If your framework parses the JSON and you re-serialize it, `{"a":1, "b":2}` can become `{"a":1,"b":2}`: same data, different bytes, different hash, so the check fails. That's why we keep `req.rawBody` (Stripe-style). Paymob signs selected *fields* instead, so for Paymob the order of those fields is what matters.
- **Constant-time:** `a === b` stops at the **first different character**. A signature starting with the right character takes a few nanoseconds longer to reject. With enough requests an attacker can measure this and guess the signature character by character. `crypto.timingSafeEqual` always compares **every** byte, so the time reveals nothing.

### 3. At-least-once delivery, and why every consumer must be idempotent
A network can't guarantee "exactly once". If the provider sends a webhook and your `200` gets lost on the way back, the provider can't know whether you got it, so it **sends it again**. Providers choose "at least once" (never lose a message, sometimes duplicate it) over "at most once" (never duplicate, sometimes lose it), because losing a payment is worse.

So **duplicates are normal, not a bug**, and the receiver must make them harmless: processing the same event twice must have the same effect as once (**idempotent**). We do that with a unique index on `{provider, eventId}`: the second insert fails with E11000, and we answer 200 without doing anything. The same idea as Phase 3's `Idempotency-Key`, but now *we* are the server receiving retries.

### 4. Out-of-order events, and state machines that only move forward
Events travel separately, through retries and different servers, so **"pending" sent at 10:00 can arrive after "succeeded" sent at 10:01**. If you apply events in arrival order, the payment goes back to pending, which is wrong.

The fix: a **state machine** (created → pending → succeeded → refunded) where only forward moves are allowed, enforced **in the update filter**: `updateOne({ _id, status: { $in: allowedFrom } }, { $set: { status: next } })`. A stale event matches nothing, so it's recorded as `ignored`. Using the filter (not "read, check in JS, then write") also makes it safe when two events arrive at the same moment, the same as the order transitions in Phase 3.

### 5. Ports and adapters: why the provider sits behind an interface
- The **port** is the interface your app needs (`createPayment`, `parseWebhook`, `fetchStatus`, `refund`), written in **your** words (`PaymentEvent`, amounts in piasters).
- **Adapters** translate that to each provider (Paymob's `amount_cents` and HMAC field list, Stripe's signed body…).

Benefits: tests use a **fake adapter** with no network and no secrets; provider quirks live in **one file**; switching or adding a provider doesn't touch checkout or order code. Also called **hexagonal architecture**. You'll see it in real teams for anything external: email, SMS, storage, shipping companies.

### 6. Why external calls happen after a transaction commits
- **A transaction can be retried or rolled back; an HTTP call can't be undone.** `connection.transaction()` re-runs its callback on transient errors. A provider call inside it would create **two** payment sessions. If the transaction then aborts, the provider has a payment for an order that doesn't exist.
- **Locks and time.** The provider may take 2–10 seconds. Meanwhile the transaction stays open, holding the stock documents, and other checkouts wait or conflict.
- **Order of facts.** Committing first means the order **exists** before any money can move, so a webhook always finds something to attach to.

The cost: the call can fail **after** the commit. So we design for it: the order stays `awaiting_payment`, the response says `PAYMENT_NOT_STARTED`, and `POST /orders/:n/pay` retries.

### 7. Reconciliation as the safety net for lost messages
Even with retries, webhooks get lost: your server was deploying, the tunnel URL changed, the provider gave up after N retries. Webhooks are a **push** channel; reconciliation is **pull**: periodically ask the provider "what is the status of payment X?" for payments stuck in `created/pending`.

Key rule: the answer goes through **the same processing code as a webhook**. One place decides what "paid" means, and deduplication still works if the real webhook arrives later. Banks and finance teams do the same thing at a bigger scale: they compare their records with the provider's daily settlement file, and every difference becomes a ticket.

### 8. The dual-write problem and the transactional outbox
"Mark the order paid" (database) and "send the email" (another system) can't share one transaction. Whatever order you do them in, a crash in between leaves them disagreeing: paid but never told, or told but not paid. Doing the email *inside* the transaction is worse, because the transaction can be retried (duplicate emails) or rolled back (email for nothing).

**Outbox:** don't do the side effect; **write a row saying it must be done** (`outbox: {type: 'order.paid', …}`) **in the same transaction** as the order change. Both are committed or neither is. A separate worker later reads pending rows, sends the email, and marks them sent. If it crashes it retries, so delivery is at-least-once, and the receiver must be idempotent again (concept 3).

### 9. Reservations, deadlines, and the late-payment edge case
- **Reservation:** stock is taken **at checkout**, before payment, so two customers can't both pay for the last item. But reserved stock that is never paid blocks real buyers, so…
- **Deadline:** unpaid card orders are released after N minutes by a job (stock back, order cancelled, attempts expired). The job reuses Phase 3's cancel logic.
- **Late payment:** the customer pays **after** the release. Now you have money for a cancelled order. You need a **written rule**: try to re-reserve the stock atomically; if it works, revive the order; if not, refund automatically. Making the provider's session expire *before* your deadline reduces how often this happens, but never to zero, because clocks and networks disagree.

### 10. Why your servers should never see card numbers (PCI DSS)
**PCI DSS** is the card industry's security standard. If card numbers **pass through** your servers (even if you never store them), your servers, network, logs, deploy pipeline and staff fall under hundreds of requirements and audits. A single `console.log(req.body)` could leak thousands of cards.

With **hosted checkout**, the customer types the card **on the provider's page**. You only receive a reference and a status. You're in the smallest compliance scope (a short self-assessment), and a breach of your database leaks no card data. The rule for any team: **never build your own card form unless the company is ready to become a PCI-audited payment company.**
