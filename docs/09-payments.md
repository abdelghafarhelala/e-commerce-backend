# Payments (card, through a hosted checkout)

Built in [Phase 4](./phase-4-payments.md). Cash on delivery (`cod`) is unchanged; this doc is about `paymentMethod: "card"`.

## Where the code is

| File | What it does |
|---|---|
| [`src/payments/payment-provider.ts`](../src/payments/payment-provider.ts) | The **port**: `PaymentProvider` (`createPayment`, `parseWebhook`, `fetchStatus`, `refund`) and `PaymentEvent`, in our words (piasters, our statuses) |
| [`src/payments/providers/fake.provider.ts`](../src/payments/providers/fake.provider.ts) | In-memory adapter for tests and local dev. Signs webhooks with HMAC-SHA256 over the **raw body** (header `x-fake-signature`). Test helpers: `webhook()`, `setStatus()`, `failNextCreate()`, `failNextRefund()`, `refunds` |
| [`src/payments/providers/paymob.provider.ts`](../src/payments/providers/paymob.provider.ts) | Paymob adapter: **cards and mobile wallets**. How it works: "Paymob" below |
| [`src/payments/providers/signature.ts`](../src/payments/providers/signature.ts) | `safeEqualHex`: constant-time comparison (`timingSafeEqual`) |
| [`src/payments/payment-state.ts`](../src/payments/payment-state.ts) | Payment state machine (forward-only) |
| [`src/payments/payment-attempts.service.ts`](../src/payments/payment-attempts.service.ts) | Starts an attempt at the provider (idempotent per order + key), `latestFor`, `expireOpen` |
| [`src/payments/schemas/`](../src/payments/schemas) | `payments` and `webhook_events` collections |
| [`src/outbox/`](../src/outbox) | `outbox` collection + `OutboxService.add(type, payload, session, dedupeKey?)` |
| [`src/orders/payment-webhooks.controller.ts`](../src/orders/payment-webhooks.controller.ts) | `POST /payments/webhooks/:provider`, `GET /payments/return` |
| [`src/orders/payment-events.service.ts`](../src/orders/payment-events.service.ts) | **The one place that decides what an event means** (webhooks and reconciliation both use it) |
| [`src/orders/payment-jobs.service.ts`](../src/orders/payment-jobs.service.ts) | Release unpaid orders (every minute), reconciliation (every 5 minutes); run by the maintenance queue |
| [`src/orders/order-refunds.service.ts`](../src/orders/order-refunds.service.ts) | Admin refunds + the provider refund call |

The payments module knows **how to talk to the provider**. The orders module decides **what a payment means for an order**. Dependencies point one way (orders → payments).

## Data

### `orders` (new fields)
- `status` can start at **`awaiting_payment`** (card). Only a verified payment moves it to `pending`; an admin `PATCH .../status` to `pending` is refused (`409 INVALID_STATUS_TRANSITION`).
- `paymentStatus`: `unpaid` → `paid` → `refund_pending` → `refunded`. Separate from `status`: a cancelled order can still be `paid` (until refunded).
- `paymentDeadline` (card orders while unpaid, else `null`), `paidAt`.
- `paidWith`: `card`, `wallet` or `null` (not paid, or the provider didn't say). For the texts: "back to your card" is wrong for a wallet.
- `voucher` (`{ reference, payBy }` or `null`): she chose Fawry and pays later with this number. See "Fawry".

### `payments`: one document per **attempt**
`order`, `orderNumber`, `provider`, `providerRef` (the provider's session id), `providerTransactionId` (set once paid; needed for refunds), `amount` (= `order.total`), `currency`, `status`, `checkoutUrl`, `lastEventAt`, `idempotencyKey` (hidden in JSON).
Unique: `{provider, providerRef}`, `{order, idempotencyKey}`. Index `{status, createdAt}` for reconciliation.

```
created ──► pending ──► succeeded ──► refunded
   │           │            ▲
   └───────────┴─► failed ──┤   (customer retried the card on the same session)
               └─► expired ─┘   (late payment: the money is real)
```

### `webhook_events`: every event, raw
`provider`, `eventId`, `payload`, `signatureValid`, `processedAt`, `result` (`processed | ignored | flagged | rejected`), `note`. Unique `{provider, eventId}`.
Look here for **flagged** events (wrong amount, unknown payment, paid twice): they need a human.

### `outbox`
`type`, `payload`, `status` (`pending | sent | failed`), `attempts`, `availableAt`, optional unique `dedupeKey`. Types written by payments: `order.paid`, `order.refunded`, `order.late_payment_refunded` (checkout also writes `order.placed`, and `stock.low`). Delivered by the outbox relay, see [10-jobs.md](./10-jobs.md).

### Stock ledger
Card checkout writes `reservation` movements (not `sale`). **Decision:** when the payment succeeds, the reservation simply stands (no extra movement). Unpaid release or customer cancel before payment writes `release`; cancel/refund after payment writes `return`.

## Endpoints

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/checkout` | user | `paymentMethod: "card"` → `201` with `payment` and `notices` (below) |
| POST | `/orders/:orderNumber/pay` | owner | New attempt for an `awaiting_payment` order. `Idempotency-Key` required. `201` new / `200` replay. `409 ORDER_NOT_PAYABLE` (not card, not awaiting, or deadline passed), `502 PAYMENT_PROVIDER_UNAVAILABLE` |
| POST | `/payments/webhooks/:provider` | provider (public) | Signature checked. `401` bad signature (stored as `rejected`), `404` unknown provider, otherwise **always `200`** with `{ result }`: `processed`, `duplicate`, `ignored`, `flagged` |
| GET | `/payments/return` | browser | Where the provider sends the customer. Ignores its query string; returns `{ status: "checking" }`. With `PAYMENT_RETURN_URL` set, the customer goes to that page of the website instead, with `?order=<number>`. It changes nothing: whether an order is paid comes from the provider |
| POST | `/admin/orders/:orderNumber/refund` | admin | `{ reason? }`. Full refund of a paid card order: cancels it (stock back) if needed, `paymentStatus: refund_pending`, asks the provider. After delivery: `/admin/returns`. Safe to repeat. `409 ORDER_NOT_REFUNDABLE` (COD, unpaid, or shipped/delivered), `502 PAYMENT_PROVIDER_UNAVAILABLE` (recorded; call again) |

### Checkout / order response for card
```jsonc
{
  "orderNumber": "ORD-2026-000012",
  "status": "awaiting_payment",
  "paymentMethod": "card",
  "paymentStatus": "unpaid",
  "paymentDeadline": "2026-12-14T10:15:00.000Z",
  "total": 25000,
  "payment": {                       // null for COD, or if the provider was down
    "id": "…", "status": "created", "provider": "paymob",
    "providerRef": "217503754", "amount": 25000, "currency": "EGP",
    "checkoutUrl": "https://accept.paymob.com/unifiedcheckout/?publicKey=…&clientSecret=…"
  },
  "notices": []                      // [{ "code": "PAYMENT_NOT_STARTED" }] when payment is null
}
```
Replaying `POST /checkout` with the same `Idempotency-Key` returns the same payment (and retries starting it if the provider was down the first time).

## Processing an event (webhook or reconciliation)

One transaction:
1. Insert into `webhook_events`. Same `eventId` again → unique index → **`duplicate`** (nothing else happens). If processing crashes, this insert rolls back too, so the provider's retry is processed normally.
2. Find the payment by `providerRef` (unknown → `flagged`).
3. Amount and currency must equal the payment's (else `flagged`, order untouched).
4. Move the payment forward; the allowed "from" statuses are in the update filter. Not allowed → `ignored` (stale / out of order).
5. `succeeded`:
   - order `awaiting_payment` → `pending`, `paid`, other open attempts expired, outbox `order.paid`;
   - order already paid → `flagged` ("paid twice: needs a refund");
   - order `cancelled` → **late payment** rule (below).
6. `refunded`: order `paid/refund_pending` → `refunded`, outbox `order.refunded`.

A **part** can go back too, when a customer returns some of an order ([08-orders.md](./08-orders.md), "Exchanges and returns"). `refunded` is first tried as such a part: by the refund's own id (`PaymentEvent.refundId`), or, when the news comes before we know the id, by its exact amount. The order becomes `refunded` only when the parts add up to all she paid. Tested with the fake provider, and with Paymob's test mode.

Provider HTTP calls (a late-payment refund) run **after** the commit.

### Late payment rule
Money arrives for a cancelled order:
- Cancelled **by the deadline job** and all stock can be re-taken (atomic conditional `$inc`, all lines or none) → order revived `cancelled → pending` (special path, not in `TRANSITIONS`), `paid`, `reservation` movements, outbox `order.paid`.
- Otherwise (stock gone, or the customer cancelled on purpose) → order stays `cancelled`, `paymentStatus: refund_pending`, outbox `order.late_payment_refunded`, provider refund requested after commit. If the provider is down, it stays `refund_pending` and an admin retries with the refund endpoint.

## Jobs
- **Release** (every minute): `awaiting_payment` orders past `paymentDeadline` → cancelled by `system` with reason `payment deadline passed`, stock released, open attempts expired. Uses the same `OrdersService.cancelInTransaction` as customer/admin cancels.
- **Reconciliation** (every 5 minutes): open attempts older than `PAYMENT_RECONCILE_AFTER_MINUTES` → `provider.fetchStatus` → final answers go through the same processing with `eventId = reconcile:<providerRef>:<status>`.
- Both are BullMQ schedules (since Phase 5): one schedule in Redis, each tick is one job taken by one worker, however many servers run.

## Flutter contract

1. `POST /checkout` with `paymentMethod: "card"` and an `Idempotency-Key`.
2. If `payment` is not null: open `payment.checkoutUrl` in a WebView (cards are typed **only** on the provider's page).
3. If `payment` is null with `PAYMENT_NOT_STARTED`: show "Try again" → `POST /orders/:orderNumber/pay` with a **new** `Idempotency-Key` per tap (reuse it only to retry the same tap after a network error).
4. When the WebView reaches `/payments/return`, **don't read its query parameters**. Close it, show "Checking your payment…", and poll `GET /orders/:orderNumber` every 2–3 s for up to ~1 minute until `paymentStatus == "paid"` (success) or `status == "cancelled"`.
5. Still `unpaid` after a minute: show "We're confirming your payment, we'll notify you" and let the order screen refresh later (reconciliation may confirm it a few minutes later).
6. Show `paymentDeadline` on unpaid orders: "Unpaid orders are cancelled after 15 minutes."
7. Refund states to display: `refund_pending` "Refund in progress", `refunded` "Refunded".

## Fawry: paying later with a number (asleep)
She picks Fawry, gets a **number**, and pays it at a kiosk or in the Fawry app, hours later. In our code such a number is a **voucher**. The company we used for it (XPay) is gone, and the Paymob adapter doesn't offer Fawry yet. So nobody gets a number today; the code stays, tested with the fake provider, for the day we turn Fawry on at Paymob.

1. The provider says "she has a number, not paid yet". For us that is `pending` + `PaymentEvent.voucher`.
2. The order gets `voucher: { reference, payBy }`, and `paymentDeadline` moves to `payBy` + 5 minutes. `payBy` is when the number stops working, and never more than `PAYMENT_VOUCHER_HOURS` (24) after the order was **placed**: a new number on another try doesn't start the time again. She gets the email `order-voucher`.
3. She pays: `succeeded` → paid, like a card. The number stays on the order, so we know no card paid (the texts then don't say "back to your card"). The number ends unpaid: `failed` → `voucher: null`.
4. She pays by card after all (`POST .../pay` again): `voucher: null`, and the old attempt is `expired`. If she pays the number **too**, it is flagged as a second payment that needs a refund.

- **Lost messages.** `reconcile` also finds numbers we were never told about. An order with a number is asked about once an hour, not every 5 minutes, and one last time before it is cancelled.
- **At most 3** orders of one person (without an account: one mobile) may wait for a number: they hold stock and cost nothing. The next card order gets `409 TOO_MANY_UNPAID_ORDERS`.

## XPay (removed)
We used it for the first real tests, and left it in December 2026: it has no mobile wallets. Its adapter is in the git history. Old payments keep `provider: "xpay"`: their orders open as before, but this app can't ask XPay for a refund any more (do it in XPay's own dashboard).

## Paymob: cards and mobile wallets
Written from [Paymob's documentation](https://developers.paymob.com/paymob-docs/) (December 2026). Test and live use the same address; the keys decide.

1. **Paying.** `POST /v1/intention/` with one **integration ID** for each way to pay (a number that Paymob gives to "cards" and to "wallets"). She picks on Paymob's page. The page closes 1 minute before our own deadline.
2. **A refused card is not the end.** She can try again on the same page, so one Paymob order can have several transactions. That's why the release job asks Paymob about failed attempts too, before it cancels an order.
3. **Money going back is a new, "successful" transaction**, a child of the payment. We read it as a refund, never as a second payment.
4. **No double refunds.** Paymob has no `Idempotency-Key`: asked twice, it pays twice. So before each refund we ask Paymob how much of this payment went back already, and compare it with our books (`RefundInput.alreadyRefunded`):
   - the same: send the refund;
   - exactly this refund more: it was sent and only the answer got lost, so we only write it down;
   - anything else (for example a refund made by hand in Paymob's dashboard): we stop, and a person has to look.
5. **Two ways to log in.** The secret key makes payments and refunds. The older **API key** is changed for a short-lived token, to ask about transactions.
6. **The signature** (`?hmac=`) covers 20 fields, not the whole message. `is_refund`, `parent_transaction` and `refunded_amount_cents` are not among them, so the code never trusts one of these alone.
7. **A second kind of message, only a doorbell.** To the address in Paymob's dashboard comes what they document: `?hmac=` in the address, and `{ type, obj }`. To the `notification_url` that we send with each payment comes something else (seen on staging, December 2026): nothing in the address, and `{ hmac, transaction, intention }`. How that `hmac` is made is not published, and the documented way gives another value. So we never believe this message (`hintIn`): it only makes us ask Paymob at once, at most every 3 seconds for one payment (`askNow`).
8. **Coming back.** Paymob adds its own words to the address of our order page, and one is also called `order` (its own number). The website finds ours by `ORD-`, and then cleans the address.

**Tried with the real test mode** (staging, 28 December 2026): a card and a wallet (paid within seconds), a full refund of each, and a refund of a part of a card order. Paymob's answer to a refund already says that it is done.

**Not seen yet:** a refund of a part of a wallet payment, how Paymob writes an empty field in the signature, and whether messages about refunds arrive.

## Trying it with Paymob's test mode
1. Paymob dashboard, switch at the top on **Test**. **Settings** → **API Keys**: secret key, public key, API key and HMAC secret. **Settings** → **Payment Integrations**: the two integration IDs. Into `.env`, with `PAYMENT_PROVIDER=paymob` (names in [`.env.example`](../.env.example)).
2. `cloudflared tunnel --url http://localhost:3001` → set `APP_PUBLIC_URL` to the printed URL, restart the app.
3. In **Payment Integrations**, open each of the two and set the **Webhook URL** to `<APP_PUBLIC_URL>/payments/webhooks/paymob` (no `/v1`). We send this address with every payment too; the setting is for messages that don't belong to one, like a refund made by hand. A message that comes twice is counted once.
4. Checkout with `paymentMethod: "card"`, and open `checkoutUrl`.
   - Card: `5123 4567 8901 2346`, name `Test Account`, `01/39`, CVV `123`.
   - Wallet: number `01010101010`, PIN `123456`, OTP `123456`.
5. Check `webhook_events` (a `processed` row) and the order (`paid`, with `paidWith`). If the HMAC never matches, compare `PAYMOB_HMAC_FIELDS` with Paymob's current docs.

Tests always use the fake provider (`test/setup-env.ts` forces it), whatever `.env` says.
