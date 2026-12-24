# Addresses, checkout and orders (Nest)

## Location

```
src/addresses/            address book (governorates.ts, schema with one-default index)
src/orders/
  order-state.ts          OrderStatus, PaymentMethod, TRANSITIONS table (the state machine)
  schemas/order.schema.ts Order + embedded OrderItem / ShippingAddress / StatusChange snapshots
  schemas/counter.schema.ts
  order-number.service.ts ORD-YYYY-NNNNNN from an atomic counter
  checkout.service.ts     POST /checkout (the transaction + idempotency)
  orders.service.ts       reads, transitions, cancel
  checkout.controller.ts, orders.controller.ts (OrdersController + AdminOrdersController)
src/common/errors/api-exception.ts   errors with a machine-readable `code`
```

## Error bodies with codes

`ApiException(status, code, message, details)` → `{ statusCode, message, code, data: details }`. Clients branch on `code`, never on `message`. Errors without a code keep the old shape (`data: null`).

## Addresses (JWT)

| Method | Path | Notes |
|---|---|---|
| GET | `/addresses` | Own addresses, default first |
| POST | `/addresses` | `{ fullName, phone, governorate, city, street, building?, floor?, apartment?, landmark?, isDefault? }`; max 10; the first is the default |
| PATCH | `/addresses/:id` | Own only (else 404) |
| DELETE | `/addresses/:id` | Own only |
| POST | `/addresses/:id/default` | Switch the default (transaction) |

- `phone`: `01[0125]XXXXXXXX` or `+201[0125]XXXXXXXX`. `governorate`: one of the 27 slugs in `governorates.ts`.
- **One default per user** is enforced by a partial unique index `{ user }` where `isDefault: true`.

## Checkout (JWT)

```http
POST /checkout
Idempotency-Key: <one UUID per checkout attempt>
{ "addressId": "…", "paymentMethod": "cod", "expectedTotal": 37100, "notes": "optional" }
```

| Result | When |
|---|---|
| **201** + order | Order created |
| **200** + the same order | Same key + same body already succeeded (idempotent replay, nothing taken again) |
| 400 | Missing/invalid `Idempotency-Key`; `CART_EMPTY` |
| 404 | Address not found / not the user's |
| 409 `CART_NOT_READY` | A cart line isn't `ok`; `data.notices` lists why |
| 409 `NO_DELIVERY_THERE` | We don't deliver to this governorate; `data: { governorate }` |
| 409 `TOTAL_CHANGED` | `expectedTotal` ≠ server total; `data: { expectedTotal, subtotal, shippingFee, total }` |
| 409 `OUT_OF_STOCK` | Stock taken by someone else meanwhile; `data: { variantId, sku }`; nothing changed |
| 409 `TOO_MANY_OPEN_ORDERS` | Cash on delivery only: 3 open (pending/confirmed) orders already; `data: { open, max }` (Phase 8, decision 8) |
| 422 `IDEMPOTENCY_KEY_REUSED` | Same key, different body |
| 429 `TOO_MANY_REQUESTS` | 10 orders placed in the last hour; `Retry-After` (Phase 8, decision 8) |

Flow: replay check → order limits → own address → recompute cart (`CartService.getCheckoutCart`) → snapshot lines from the catalog → totals (the governorate's delivery price, see below) → order number (outside the transaction) → **transaction:** per line, sorted by variant id, `findOneAndUpdate({ _id, isActive, stock: { $gte: qty } }, { $inc: { stock: -qty } })`; `sale` movements (`refType: 'order'`, `refId: orderNumber`); create order; empty cart.

**Idempotency:** unique index `{ user, idempotencyKey }`; `requestHash` = SHA-256 of `{ addressId, paymentMethod, expectedTotal, notes }`. Parallel requests with the same key: the losers' transactions roll back on the duplicate key and they answer with the winner's order.

## Checkout without an account (website, Step 7)

```http
POST /checkout/guest
X-Cart-Token: <the guest cart's token>
Idempotency-Key: <one UUID per checkout attempt>
{ "address": { "fullName": "…", "phone": "010…", "governorate": "giza", "city": "…", "street": "…" },
  "email": "optional, needed for a card", "paymentMethod": "cod", "expectedTotal": 37100 }
```

The same answers as above, plus `accessToken`: the key to this one order. Nobody else gets it, and no other answer has it.

| Method | Path | Header | What |
|---|---|---|---|
| GET | `/guest-orders/current` | `X-Order-Token` | The order. A wrong key: 404 |
| POST | `/guest-orders/current/pay` | `X-Order-Token`, `Idempotency-Key` | Pay by card again after a failed try |
| POST | `/guest-orders/current/cancel` | `X-Order-Token` | `{ reason? }`. The same rules as an account's cancel |
| POST | `/guest-orders/find` | none | `{ orderNumber, phone }`, for a guest who lost the link. See below |

_Why a header and not the address:_ addresses are written in logs, headers aren't.

**Finding an order without the link.** The order number and the mobile number are a *weak* proof: order numbers count up, and many people know her mobile. So it opens less than the link does: status, times, products, totals, governorate and city. Never the name, street, mobile or the link's key, and no cancelling or paying. A wrong number, a wrong mobile and an account's order all get the same 404. Guessing stops at 10 wrong tries an hour for one mobile, and 20 questions per visitor in 15 minutes (429).

**Against fake orders** (nothing is paid in advance, so somebody could order for fun):

| Rule | Answer |
|---|---|
| 3 open cash orders for one mobile number, or for one account | 409 `TOO_MANY_OPEN_ORDERS`. For a guest without numbers: it would tell a stranger about that mobile |
| 30 pieces in one cash order without an account | 409 `GUEST_ORDER_TOO_BIG`, `data: { max }` |
| 20 placed orders in an hour, and 60 tries in 15 minutes, from one visitor | 429 |
| A person confirms | A new cash order is `pending` until somebody phones the customer and moves it to `confirmed` |

An account doesn't need a confirmed email to order any more. _Why:_ somebody without an account orders without any email, so the rule only punished people who signed up.

## Delivery prices (`src/delivery/`)

One document (`delivery_settings`) with a price, days and an on/off switch for each of the 27 governorates, and one "free from" for all.

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/store/delivery` | public | `{ freeFrom, places: [{ governorate, fee, minDays, maxDays, returnDays, isActive }] }` |
| GET | `/admin/delivery` | admin | The same, never from the cache |
| PUT | `/admin/delivery` | admin | `{ freeFrom?, places? }`. Only the places you send change. In the audit log as `delivery.update` |

Until the first save, `SHIPPING_FEE` and `FREE_SHIPPING_THRESHOLD` count for every place. The order keeps the price and the days (`deliveryDays`, `returnDays`) of the day it was placed.

`returnDays` is how long the customer has to exchange or return, counted from the day the order arrives (1 to 60). `null`: the website gives no number.

## Shop settings (`src/shop-settings/`)

What the owner changes without a programmer: one document (`shop_settings`), edited on the dashboard's "Settings" page.

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/store/settings` | public | All the fields below. Kept 10 minutes in Redis, and thrown away at every save |
| GET | `/admin/settings` | admin | The same, never from the cache |
| PUT | `/admin/settings` | admin | Only the fields you send change. `null` or an empty text: shown nowhere. In the audit log as `settings.update` |

| Field | What it is |
|---|---|
| `whatsapp` | An Egyptian mobile. Saved as `201012345678`, the way WhatsApp's links want it |
| `phone`, `email`, `hoursAr`, `hoursEn` | How to reach the shop, and when somebody answers |
| `facebook`, `instagram`, `tiktok` | `https` links to that site only: they become links on every page |
| `announcementAr`, `announcementEn` | One line on top of every page (120 letters) |
| `returnShipping` | `customer` (the default) or `shop`: who pays the courier when something comes back |
| `returnRulesAr`, `returnRulesEn` | The shop's own return rules, one on each line |

## Order document

`orderNumber`, `user` (`null` for a guest), `guestEmail`, embedded `items[]` (`variant`, `product`, `name`, `nameAr`, `sku`, `options`, `size` (`key`, `name`, `nameAr`), `color` (`key`, `name`, `nameAr`, `hex`), `image`, `unitPrice`, `discountType`, `discountValue`, `finalUnitPrice`, `quantity`, `lineTotal`), `shippingAddress` (copy), `subtotal`, `shippingFee`, `total` (integers, piasters), `currency`, `paymentMethod` (`cod`), `status`, `statusHistory[]` (`from`, `to`, `at`, `by`, `byRole`, `reason`), `notes`. `idempotencyKey` and `requestHash` are never returned.

Everything shown on an order is a **snapshot**: renaming/repricing the product or editing the address doesn't change existing orders. The same for the Arabic name, the size and the color. On orders made before the website's Step 1, `nameAr`, `size` and `color` are `null`: show `name` and `options`.

## Status machine

```
pending → confirmed → processing → shipped → delivered → returned
   └────────┴─────────────┴──→ cancelled
```

- `TRANSITIONS` in `order-state.ts` is the only source of allowed changes. Invalid → 409 `INVALID_STATUS_TRANSITION` with `data.allowed`.
- Updates are atomic with the expected current status in the filter; a concurrent change → 409 `ORDER_STATUS_CHANGED` with the current status.
- **Cancel** = status + stock back (`$inc`) + `return` movements in one transaction. Customers and guests: own orders in `awaiting_payment`/`pending`/`confirmed`. Was it paid already? It stays `paid`, and the admins get the email `refund-needed`: a person sends the money back with the refund button. Admins: also `processing`. Not cancellable → 409 `ORDER_NOT_CANCELLABLE`. A second cancel is refused, so stock is returned once.
- `delivered → returned` does **not** restock automatically (a person inspects the item first).

## Order routes

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/orders` | JWT | Own orders, newest first, `?group&page&limit`. `group=current`: still on the way; `past`: delivered, returned, cancelled |
| GET | `/orders/:orderNumber` | JWT | Own order; others → 404 |
| POST | `/orders/:orderNumber/cancel` | JWT | `{ reason? }` |
| GET | `/admin/orders` | admin | `?customer=account\|guest&status&paymentStatus&paymentMethod&governorate&minTotal&maxTotal&from&to&search&sort&page&limit`. `search`: part of an order number, a name (any Arabic spelling), a phone (4 digits or more) or the start of an email. `sort`: `newest` (default), `oldest`, `total_asc`, `total_desc`. Also `orderNumber` and `email`, exact |
| GET | `/admin/orders/totals` | admin | `{ total, toConfirm, inProgress, sales, highestTotal }` of all orders. `sales` leaves out cancelled orders and unpaid card orders, like the daily report |
| GET | `/admin/orders/status-counts` | admin | `{ total, byStatus: { pending: 3, … } }` for the status tabs. Takes the list's filters; `status`, `sort` and the page change nothing |
| GET | `/admin/orders/:orderNumber` | admin | Any order |
| PATCH | `/admin/orders/:orderNumber/status` | admin | `{ status, reason? }` (`cancelled` restocks) |

## Client contract (Flutter)

- Generate a UUID when the checkout screen opens; send it as `Idempotency-Key` on every attempt **and every retry**. Make a new one only when the cart or the address changes.
- After a network error on "Place order", **retry with the same key**. A new key could create a second order.
- Send `expectedTotal` = the total on screen. On `TOTAL_CHANGED`, show `data.total` and ask the user to confirm; on `CART_NOT_READY` / `OUT_OF_STOCK`, send them back to the cart.
- Show orders by `orderNumber`; the timeline is `statusHistory`. Customers get `{ from, to, at }`; who of the staff did it, and why, is only in the admin's answers.
