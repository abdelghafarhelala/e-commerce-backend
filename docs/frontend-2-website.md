# Frontend 2: The website (Next.js + TypeScript)

> Comes after [the dashboard](./frontend-1-dashboard.md), which is online. The React words (component, state, hook...) are explained there. This page explains only the new ones. If a sentence doesn't make sense, that's a bug in this guide: ask, and we fix it.

This is the shop your customers see: `صغنن`, in Egyptian Arabic first and English second. They look, choose a size, pay cash or by card, and follow their order.

The design is ready: 33 pictures in [design/screens](./design/screens) (`S01` to `S35`). How it was made, and its ideas: [design/stitch-website.md](./design/stitch-website.md).

---

## New words

| Word | In plain words | In Flutter |
|---|---|---|
| **Next.js** | React, plus a server that prepares pages before they reach the phone | (no twin) |
| **Server rendering** | The server sends a finished page with text and prices in it. The customer sees something at once, and Google can read it | (no twin: an app is already on the phone) |
| **Server component** | A component that runs only on the server. Its code never travels to the phone | (no twin) |
| **Client component** | A component that also runs in the browser, because something happens when you tap it | A normal `StatefulWidget` |
| **Hydration** | The finished page arrives first, then React wakes it up so the buttons work | (no twin) |
| **Cache** | Keep the finished page, and give the same one to the next visitor | `CachedNetworkImage`, for a page |
| **SEO** | Everything that helps Google understand and show our pages | Store listing |
| **Open Graph** | Small hidden texts that make a link in WhatsApp show a photo, a name and a price | (no twin) |
| **Responsive** | One page that arranges itself for a phone or a computer | `LayoutBuilder` |
| **Facet** | A filter choice with a number beside it: "6-9 شهور (14)" | (no twin) |
| **Guest** | A customer who buys without an account | |

**The biggest difference from the dashboard:** the dashboard's visitors are you and your team, so it may load for a second. A website visitor comes from a Facebook link, on a phone, maybe with slow internet, and leaves if nothing appears. So **speed and Google matter here**, and that is why we use Next.js.

---

## What the backend already gives us

Product list and page, search suggestions, category tree, a cart without login (a guest cart that joins the account after login), coupons, favourites, reviews by real buyers, addresses, checkout with cash or card, my orders, cancelling, email verification and password reset. The web login we built for the dashboard works for customers too.

## What is missing (found by reading the code)

✅ = the backend has it now.

| # | Gap | What would happen | Step |
|---|---|---|---|
| 1 ✅ | A product has one name and one description | English names on an Arabic page | 1 |
| 2 ✅ | Color and size are free text (`{ "size": "6-9M" }`) | "Blue", "blue" and "لبني" are three colors, so a filter can't work | 1 |
| 3 ✅ | No girl/boy and no season on a product | Half of the filter panel is empty | 1 |
| 4 ✅ | Photos of a color can't be chosen | Tapping "blue" still shows the brown pajamas | 1 |
| 5 ✅ | The product list can't filter by size, color or age | Parents choose by size first | 2 |
| 6 | An order needed an account **and** a confirmed email | A mother must open her email before buying pajamas. Many will leave | 7 ✅ |
| 7 | There was one delivery price for all of Egypt | Aswan costs the same as Cairo | 7 ✅ |
| 8 | Our emails are only in English. (Their links opened a page that didn't exist: done in Step 6) | An Egyptian mother gets an English email | 8 ✅ |

---

## Decisions

**Decided (December 2026): option A in each.**

| # | Question | Options |
|---|---|---|
| 1 | How big is the first version? | **A. Part 1 (Steps 0 to 10) opens the shop. Part 2 adds the rest while it is already selling.** B. Everything first: opens much later, and we guess instead of learning from customers |
| 2 | Can she buy without an account? | **A. Yes: name, mobile and address.** B. An account first: safer data, fewer orders |
| 3 | How does a guest find her order again? | **A. A secret link on the thank-you page, plus order number and mobile together.** The number alone is never enough: anyone could try `000001`, `000002`... B. Only by calling the shop |
| 4 | Where does it run? | **A. Try Cloudflare in Step 0 and measure.** Its [free plan](https://developers.cloudflare.com/workers/platform/limits/) gives each request 10 ms of computing time and 3 MB for the program. Next.js may need more. Then we choose between Cloudflare's paid plan ([from $5 a month](https://developers.cloudflare.com/workers/platform/pricing/)) and Railway. B. Pay from the first day |
| 5 | How do addresses look? | **A. Arabic at `/`, English at `/en`.** Each language has its own address, so Google shows the right one. B. One address and a switch: Google sees only one language |
| 6 | Which sizes are in the filter? | **A. The real sizes** (3-6, 6-9, 9-12 months...). The five age groups on the home page are shortcuts to several sizes. B. Only the five groups: easy, but "6-12" doesn't say if 6-9 is in stock |

### Only you can answer these

We can build without them, but not **open the shop** without them.

| What | Needed before |
|---|---|
| A size chart in centimeters from your supplier | Step 4 |
| Delivery price and days for each governorate | Step 7 |
| Exchange and return rules (check Egyptian consumer law) | Step 8 |
| A WhatsApp number, and who answers it | Step 3 |
| A domain, for example `soghanan.com` (paid yearly) | Step 10 |
| Real products and photos. Everything in the pictures is invented | Step 10 |

---

## Part 1: open the shop

Same rhythm as before: **test first, one commit per step, a PR you merge.** When a step changes both repositories, the backend merges first.

### Step 0: An empty website, online ✅

> **Done and online** on staging.

- `apps/website` in the `kids-store-web` repository: Next.js, strict TypeScript, the same checks and CI.
- The new look in `packages/brand`: white page, sky blue instead of yellow, the age colors. The dashboard keeps its own colors.
- One page with the logo, put online at once. We **measure** the computing time and the size (Decision 4).

**You learn:** server and client components, and why we test the risky thing first.

### Step 1: Products that know their size and color (backend + dashboard) ✅

> **Backend and dashboard form done.** What the form sends and gets: [05-products.md](./05-products.md), the lists: [06-attributes.md](./06-attributes.md), photos of a color: [12-files.md](./12-files.md). The heights came with Step 11.

- Arabic and English name and description. Girl/boy/both, season.
- Lists of **sizes** (with centimeters) and **colors** (with both names and the color itself). A product picks from them; nobody types "blu" again.
- Photos that belong to a color.
- Migrations for the products you already have, in the "expand, fill, contract" way of Phase 9.
- The dashboard's product form gets these fields.

**You learn:** turning free text into real data without stopping the shop.

### Step 2: Filters with numbers (backend) ✅

> **Backend done.** The parameters, the answer and the table "website address → API parameter": [05-products.md](./05-products.md#the-stores-filters-website-step-2). The measurement: [11-performance.md](./11-performance.md#the-websites-filters-step-2). The filter screen itself is Step 4.

- Filter by size, color, girl/boy, season, price and "in stock". **In stock means in the chosen size.**
- The number beside each choice. Indexes, and a measurement with many products as in Phase 6.

**You learn:** facets, and why they are harder than they look.

### Step 3: The frame and the home page (`S01`, `S27`, `S31`) ✅

> **Done and online** on staging.

- Header, bottom bar on phones, footer, two languages, right-to-left.
- The winter banner: our own picture **without words**, one for phones and one for computers. The words are real text on top.
- The growth ruler with the ages, categories, new products, promises.

**You learn:** one page for a phone and a computer.

### Step 4: Categories, list, filter, search, product (`S02` to `S09`, `S28`, `S32`, `S33`) ✅
- The filter lives in the address (`/shop/<category>?size=6-9m`, for example `/shop/pajamas?size=6-9m`), so a filtered page can be sent on WhatsApp and "back" works.
- The product page: photos, colors, the ruler with sizes, "which size?" from height and age. Yassin's size is remembered on her phone, without an account.
- Google and WhatsApp: titles, a photo and a price in shared links, a list of all pages for Google.

**Left for later:** "which size?" (done in Step 11), and the list of all pages for Google (Step 10).

**You learn:** caching pages, and showing a price that is never old.

### Step 5: The cart (`S10`, `S11`, `S34`) ✅
- Works without login. The key to a guest's cart is a cookie that no script on the page can read.
- *Moved to Step 6, with the login:* her guest cart joins her account (the backend can do it already: `POST /cart/merge`).
- Gift wrapping, which is in the drawing, came with Step 15. It is asked at the payment step, not in the cart.
- Free-delivery line, coupon, "the price changed", "only one left".

### Step 6: Accounts (`S20`, `S21`) ✅
- Sign up, log in, `/verify-email`, `/reset-password`, my addresses, favourites (`S22`).
- With email and password for now. Mobile codes cost money for each message.
- The keys to a login are in cookies that no script on the page can read. A guest's cart joins her account's.
- *Backend:* sign up without a gender, favourites with the same product data as the shop's lists.
- *Settings:* the backend's `EMAIL_VERIFY_URL` and `PASSWORD_RESET_URL` must have the website's address, and the website needs its `PROXY_SECRET`.
- *Not built:* "tell me when it's back" and "the price dropped" from the drawing of the favourites (Step 15 and later), and my orders (Step 8).

**You learn:** where a browser can keep a secret, and why a key that works only once needs a queue.

### Step 7: Checkout (`S12` to `S14`, `S35`) ✅
- *Backend:* orders without an account, delivery price and days by governorate. The dashboard shows "guest" and edits the prices.
- Protection against fake orders: limits for each visitor and each mobile number, and your staff confirms by phone before sending.
- Cash, or card on the payment company's own page. We never see a card number.
- After ordering she lands on `/order`. A guest's key to it is behind the `#` of the address, which a browser never sends to any server, so it is in no log.
- An account doesn't need a confirmed email to order any more: a guest has no email at all.
- *Settings:* the backend's `PAYMENT_RETURN_URL` must be the website's `/order`.
- *Not built:* mobile wallets (the payment company must turn them on first), "free exchange in 14 days" and a day of arrival (only what the owner enters: "in 2 to 4 days").

**You learn:** opening a door to everyone without opening it to abuse.

### Step 8: After the order (`S15`, `S16`) ✅
- My orders, tracking for guests, cancelling, order again.
- Emails in Egyptian Arabic, with links that work. Pages for delivery, exchanges and privacy.
- *How a guest finds an order without the link, and what she sees then:* [08-orders.md](./08-orders.md). *The emails:* [10-jobs.md](./10-jobs.md#emails).
- *Still yours to decide, before the shop opens:* reading the privacy page once.
- *Decided after Step 8:* the days to exchange or return depend on the governorate, and the customer pays the courier. Both are changed on the dashboard, like the WhatsApp number, the phone, the email, the social links, the shop's own return rules and an announcement on top of every page.

### Step 9: When things go wrong (`S23`) ✅
- Nothing found, no internet, loading, page not found, sold out while paying.
- Keyboard, screen reader, large text.
- **Built:** without internet, a line on top says so and taps on links wait, because the browser would replace the page with its own error page. Sold out while paying: the checkout names the product and goes on with the rest in one tap. Every kind of page is tested with text twice as large and on a screen 320 points wide.
- **Not covered:** a Wi-Fi that is connected but has no internet behind it. The browser thinks it is online, so a tap on a link still ends on the browser's own error page.

### Step 10: Test it like a customer, then open
- ✅ Playwright in a real browser: a mother finds pajamas, chooses a size and pays cash, on a phone screen, in both languages. She only taps what she sees. Another test follows the links of nine pages: none may lead to nothing.
- ✅ Speed measured with a slow phone and slow internet (`npm run speed`). The main picture of a list came after 2.8 seconds, now after 1.4 (measured on our own computer). Google calls up to 2.5 good.
- ✅ For Google: a list of all pages (`/sitemap.xml`), each page's twin in the other language, price and stock of a product. **Still closed on purpose:** the switch for the opening day is `SHOP_IS_OPEN`, see the README of the website.
- ✅ The links "which size?" are gone until the size finder is built (it needs your size chart). They led to a page that said "soon".
- **Later (decided December 2026):** a separate production: its own database, keys and domain. Staging stays for practice.

---

## Part 2: while the shop is selling

Each is its own small step. The order can change after we hear from customers.

| | What | Pictures |
|---|---|---|
| 11 ✅ | "Which size?", the size chart, and **عيالي**: saved children, height marks, "the next size is near" | `S07` to `S09`, `S18`, `S19` |
| 12 ✅ | Banners and occasions edited from the dashboard, with dates | `S01`, `S31` |
| 13 ✅ | Exchanges and returns asked for on the website | `S17` |
| 14 ✅ | Reviews with fit and the child's height | `S06`, `S33` |
| 15 ✅ | "كمّلي الطقم", "قوليلي لما يرجع", gift wrap | `S06`, `S04`, `S10` |
| 16 ✅ | Login with Google. Card or mobile wallet, with Paymob | `S21`, `S13` |
| 17 | The app, in Flutter: you know this part already | `S24` to `S26` |

**Step 11, how it works:**
- **The size chart** (dashboard → Attributes → Size → "Size chart"). From and to, in centimeters, for every size, all in one window. It starts with the European numbers (the list is in [06-attributes.md](./06-attributes.md)). The product page, the ruler on the home page and "which size?" all read it.
- **Which size?** On the product page, also without an account: she types the height, or picks the age. The answer can be chosen with one tap.
- **عيالي** (in her account). A first name, a birthday, and the height if she knows it. Each child has their size, a button to everything in it, and a ruler with the heights over time. On a product page she sees which size is for which child.
- **"The next size is near".** The last height plus what children of this age usually grow (the tables of the World Health Organization). We say it about two months before. After 3 months (6 from the age of two) we ask her to measure again.
- **Private.** The staff can not see the children, not even an admin. She deletes them whenever she wants, and they go with the account.

**Step 12, how it works** (dashboard → Banners):
- **Two places.** The *big banner* on top, one at a time. *Occasions*: smaller cards under "لكل مناسبة", at most six.
- **Dates.** A banner can have a first and a last day. When two big banners share a day, the one that **started last** wins, and the other one comes back by itself: winter all season, Eid for five days, then winter again.
- **Pictures without words.** A big banner has two: tall for phones (3:4), wide for computers (12:5). An occasion has one (3:2). The words are real text on top, in two languages.
- **A tap** opens a list we know (new in, girls, sale...), a category, or a search. Never a typed address: a wrong letter would be a dead link on the first page.
- **None yet?** The website shows its own winter banner, and no occasions.

**Step 13, how it works** (dashboard → Returns):
- **She asks** on her order's page, for one item at a time: another size or color, or her money. With an account, or as a guest with her link.
- **We answer** yes or no, and call her about the courier. Then "it arrived": back to the stock or not, and the money.
- **Her money.** Card: the same card, by itself. Cash: your team agrees with her on the phone, then presses "Money given back". No bank numbers are kept.
- **How long.** The days of her governorate, 14 where you set none. Broken or not what she ordered: at least 30 days, and we pay the courier.
- **The delivery fee** goes back only when the whole order was broken or wrong.

**Step 14, how it works** (on a product's page, and on the page of an order that arrived):
- **Who writes.** Only somebody who got the product, with an account. One review for each product; she can change or delete it.
- **What she says.** Stars. If she wants: small, right or big, how tall the child is, and some words. The size she bought comes from her order by itself.
- **What others see.** The average, how many gave each number of stars, "most say it fits", and the reviews. Her name is short ("Mona A."), because a review can say how tall her child is.
- **No photos.** The drawing had them. Mothers would send pictures of their children, and we never keep those.
- **You** can hide a review (dashboard → Reviews). The stars are then counted without it.

A button for something in Part 2 is **not shown** in Part 1. An empty promise is worse than no button.

---

**Step 15, how it works:**

- **Complete the set.** In the dashboard, on a product's edit page, you pick up to 3 products that go with it. The product's page shows them with their sizes, and one button puts the whole set in the cart. What is sold out or hidden is skipped by itself.
- **Tell me when it's back.** On a product's page, she picks the size that is sold out and types her email. Every 5 minutes a job (`send-stock-alerts`) looks at what is in stock again, writes to everyone who waited for it, and deletes their requests. One request is one email. We don't hold a piece for her, and the email says so. Nobody waits longer than half a year, and one address waits for 20 things at most. The dashboard shows how many wait for each size: that is what to order first.
- **Gift wrap.** Off until you type a price in the dashboard → Shop settings (0 means free). Then the checkout asks "is it a gift?", with some words for the card. The price is part of the total, and the order shows it to the staff. It goes back to her only when the delivery does: when the whole order came back because of our mistake.

**Step 16, how it works:**
- **Continue with Google.** Under the login and the sign-up. One tap, no password to remember, and no "confirm your email". She comes back to the page she was on, with her cart and the heart she tapped. The button appears when the backend has its two Google settings: see [02-auth.md](./02-auth.md), "Turning it on".
- **Not inside Facebook, Instagram or TikTok.** Google refuses a login in the little browser inside other apps, so there is no button there. She can still log in with a password, or buy without an account.
- **No phone number.** Google doesn't tell us one. The checkout asks for it with the address, as always, and her first order that isn't a gift saves it on her account. Until then the dashboard shows "No number".
- **Card or wallet (after Step 16).** XPay has no mobile wallets and no date for them, so we move to Paymob, which has both on one page: Visa, Mastercard, and wallets like Vodafone Cash. The words "back to your card" are only for a card ([09-payments.md](./09-payments.md), "Paymob").
- **Fawry (built, and asleep with Paymob).** She picks it on XPay's page and gets a number. Her order page shows it with the amount and until when, and she gets it by email. The order waits for it, at most 24 hours ([09-payments.md](./09-payments.md), "Fawry"). valU is on in our XPay account but hidden: XPay's documentation says it can't refund it.

## Rules for every page

- **No invented promises.** No "24 hours", "free returns", "1,200 orders" or "our branches" until it is true.
- Reviews and stars come only from real buyers. With no reviews yet, we show none.
- No countdown clocks, no "11 people are watching", no pop-up asking for an email.
- About children we keep a first name, a birthday and a height, and a mother can delete them. Never a photo.
- Every price, name and stock number is checked again by the backend at checkout. The page only shows them.

## When Part 1 is done

- [ ] A customer can buy without an account, in Arabic and English, on a phone and a computer
- [ ] The filters show only sizes that are really in stock
- [ ] Delivery has the right price for her governorate, before she confirms
- [ ] A guest can follow her order, and nobody else can
- [ ] A product link in WhatsApp shows its photo, name and price
- [ ] Emails are in Egyptian Arabic and every link works
- [ ] The main path is tested in a real browser, in CI
- [ ] It is online with its own domain, database and keys
