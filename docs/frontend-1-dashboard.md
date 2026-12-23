# Frontend 1: The admin dashboard (React + TypeScript)

> Comes after [Phase 11](./phase-11-production.md). Phase 12 (PostgreSQL) is paused, not cancelled: see the [roadmap](./ROADMAP.md).

This guide is for someone who knows this backend but is **new to React**. Every new word is explained in the word list below. If you have used Flutter, look for the "In Flutter" column: most ideas in React have a twin there. If a sentence doesn't make sense, that's a bug in this guide: ask, and we fix it.

Until now, the only way to use the API was a terminal. We will build two sites on top of it:

1. **The dashboard** (this guide): a private site for admins. Products, photos, stock, orders, refunds, coupons.
2. **The website** (its own guide, later): the public shop. Browse, cart, checkout, pay.

---

## What we decided

| Question | Answer | Why |
|---|---|---|
| Which first? | The dashboard | Simpler for learning React: no Google ranking, less design work |
| Where does the code live? | One new repository for both sites | They share types and code. The backend's tests and deploys stay untouched |
| Which tools? | **Vite** for the dashboard, **Next.js** for the website | Vite is plain React. Next.js also builds pages on the server, so Google and WhatsApp previews can read a product |
| Which languages? | **Arabic and English from the first page.** The website opens in Arabic, the dashboard in English | The customers are parents in Egypt |
| Which Arabic? | **Egyptian**, the way people speak (`ضيفي للسلة`, not `أضف إلى السلة`) | It sounds like a shop in Egypt, not like a translation |
| What is it called? | **Soghanan** (`صغنن`, "tiny and cute"), for now | It may change, so it lives in one place (below) |
| How do we design? | **Pictures first**, with Google Stitch, then code | Changing a picture takes a minute; changing a finished screen takes hours |
| What do we sell? | **Children's clothes**, in Egypt, priced in EGP | Shoppers choose by age and size first, so filters and product pages start there |

### The brand and the theme live in one place

The name and the logo **will change**, so no screen may ever contain them. One package, `packages/brand`, holds everything, and both sites read from it:

```
packages/brand
  brand.ts      ← name (ar, en), short name, support phone, social links
  logo.svg      ← the logo, and icon.svg for the browser tab
  theme.css     ← colors, fonts, corner sizes
```

- Screens use **meanings**, not colors: `bg-primary`, never `bg-teal-700`. Change `theme.css`, and both sites change.
- Texts use a placeholder: `أهلاً بيكي في {brand}`.
- A test fails if the brand's name is typed anywhere else.
- **The backend has a name too:** the sender of our emails (`EMAIL_FROM`). It must be changed together with `brand.ts`. The emails themselves are in English only, so customers need Egyptian Arabic ones before the website opens.

### What we learned from two shops in Egypt

We looked at panda-babystore.com and karamishcompany.com (December 2026). We take ideas, never their photos, texts or logo.

| Keep | Avoid |
|---|---|
| Round category pictures at the top (Panda) | A mix of languages: English headings on an Arabic page, in both |
| Two products per row on a phone (Panda) | Numbers for one country, words for another: "Free delivery over $75" beside "2000 EGP" (Karamish) |
| A large search box, always visible (Karamish) | A size written as a code: `size 12` needs a note to say it means 6 to 12 months (Panda) |
| Answers to a parent's worries near the top: cash on delivery, exchanges, free shipping from an amount (Panda) | A description that is a list of search words (Panda) |
| Warm Egyptian wording: `بتدوري علي ايه ؟` (Panda) | "11 people are watching": pressure we can't prove. We show real stock only |

---

## Words you will meet

| Word | In plain words | In Flutter |
|---|---|---|
| **Component** | A function that returns a piece of the screen (`<OrderRow />`). Screens are components inside components | Widget |
| **JSX / TSX** | HTML-like code written inside TypeScript. `.tsx` = a file that contains it | The widget tree in `build()` |
| **Props** | The values a parent gives a component | Constructor parameters |
| **State** | A value the component remembers. When it changes, React draws the component again | `setState` |
| **Hook** | A function starting with `use` that gives a component a power: `useState`, `useQuery` | Roughly: `State` + `initState` |
| **Server state** | Data that really lives in the backend (orders). The screen only has a copy, and copies get old | Data from a repository class |
| **TanStack Query** | A library that fetches server state, keeps the copy, knows when it's old, and fetches again | A Riverpod `FutureProvider` with a cache |
| **Route** | Which component shows for which address (`/orders/ORD-2026-000001`) | `go_router` |
| **Vite** | Starts the site on your Mac and shows changes at once. Also makes the final files | `flutter run` with hot reload |
| **Tailwind CSS** | Styling with small class names in the TSX: `p-4` = padding | `Padding`, `TextStyle`, … |
| **shadcn/ui** | Ready buttons, tables and dialogs, **copied into our code** so we can change them | The Material widgets |
| **Zod** | Describes the shape of data and checks it while the app runs | `fromJson` that refuses bad data |
| **i18n** | "Internationalization": every text comes from a language file, never typed in a screen | `.arb` files |
| **RTL** | Right-to-left layout, for Arabic. The whole page is mirrored | `Directionality` |
| **Origin** | Scheme + host + port: `https://shop.com`. The browser treats every other origin as a stranger | (no twin: phones have no such rule) |
| **CORS** | The rule for strangers: a page may read another origin's answer only if that server allows it | (no twin) |
| **XSS** | An attacker gets their own JavaScript to run in our page. It can read everything our page can | (no twin) |
| **CSRF** | Another website makes your browser send a request to our API, using your login | (no twin) |
| **`httpOnly` cookie** | A cookie the browser sends by itself but JavaScript **cannot read** | `flutter_secure_storage` (closest) |
| **End-to-end (e2e) test** | A program that uses the whole site like a person: a real browser, the real backend, a real database | `integration_test` |
| **Playwright** | The tool that opens the browser and clicks and types for those tests | `flutter drive` |
| **Accessibility** | Everybody can use it: with only a keyboard, with a screen reader (it reads the page aloud), with weak eyes | `Semantics` |
| **Monorepo / workspace** | One repository with several projects that can use each other's code | A repo with several packages |

**The biggest difference from mobile:** a browser runs our code next to strangers' code, and anyone can open it and read it. So **nothing secret goes in the frontend**, and hiding a button is never security. The backend's `@Roles(Role.Admin)` is what protects us.

---

## What the backend already gives us

About 50 admin endpoints exist: products, variants, stock, categories, attributes, uploads, orders, refunds, coupons, users, audit log, jobs and daily reports. The answers all have the same outer shape, and many errors carry a `code` (`TOTAL_CHANGED`), which we can translate.

## What is missing (found by reading the code)

| # | Gap | What would happen | Fix |
|---|---|---|---|
| 1 | Login returns the refresh token **in the JSON** (fine for a phone) | A browser has no safe place to keep it: with XSS, `localStorage` can be stolen | Step 2: web logins get it in an `httpOnly` cookie |
| 2 | A refresh token works **once**. Using it twice looks like theft and logs out the whole login (Phase 1's reuse detection) | Two open tabs refresh at the same moment → **you are logged out at random** | Step 2: only one tab refreshes at a time |
| 3 | Photos go from the browser **straight to R2**, which is another origin | The upload works in our script but **the browser blocks it** | Step 5: a CORS rule on the bucket |
| 4 | Swagger knows what we **send**, but not what we **get back** (no response types) | TypeScript can't warn us when a field's name is wrong | Step 1: Zod schemas for the answers |
| 5 | Products and categories have **one** name | An Arabic screen with English product names | Decision 4 |

Smaller ones: no list of all reviews for admins (only hide and unhide; added in Step 6), no search in the users list, and reports are for one day at a time. We add each when its screen needs it.

---

## Decisions

**Decided (December 2026): option A in each.**

| # | Question | Options |
|---|---|---|
| 1 | How do web logins stay safe? | **A. Refresh token in an `httpOnly` cookie, access token only in memory.** B. Both in `localStorage`: less work, but one XSS hole gives away the account |
| 2 | How does the site reach the API? | **A. Through its own address: `/api/...` is passed on to Railway.** The browser sees one origin, so no CORS for the API, and the cookie is never "third-party" (browsers block those more and more). B. Directly to the Railway address |
| 3 | What do screens look like? | **A. Tailwind + shadcn/ui.** B. Material UI: complete, but harder to make it look like ours |
| 4 | Arabic product names? | **A. Later, with the website**, as a real migration (`name: { ar, en }`, expand → migrate → contract as in Phase 9). The dashboard's own texts are in both languages now. B. Do it first, before any screen |
| 5 | Where does it run for free? | **A. Cloudflare**: you already have the account, and it can pass `/api` on. B. Vercel: also easy, but its free plan is for personal, non-commercial use |

---

## The plan

Same rhythm as the backend: **test first, one commit per step, a PR you merge.** Backend changes go in this repository, frontend changes in the new one.

### Before the code: agree on the pictures
The look is written in [design/DESIGN.md](./design/DESIGN.md), and [design/stitch-prompts.md](./design/stitch-prompts.md) has a ready prompt for each screen. Approved pictures go in `docs/design/screens/`. They are a guide for layout and feeling: we write the code ourselves.

### Step 0: The new repository
A private GitHub repository, `kids-store-web`, in its own folder **beside** the backend, not inside it. One repository for both sites, because they share the brand, the texts and the API code. To reuse only one site for another shop: copy it and delete the other app's folder.

```
apps/dashboard     ← Vite + React (now)
apps/website       ← Next.js (later)
packages/api       ← talks to the backend: types, errors, login
packages/i18n      ← Egyptian Arabic and English texts, money and dates
packages/brand     ← name, logo, theme: the only place they exist
```
With npm workspaces, strict TypeScript, ESLint, Prettier, and CI from the first day.

**You learn:** how a React project starts, what a workspace is.

### Step 1: Talking to the API
One function that every request goes through: it adds the token, unwraps `data`, and turns an error into `ApiError { status, code }`. Zod checks the answers, so a changed field fails **here** with a clear message, not as `undefined` on a screen.

**You learn:** why screens should never call `fetch` themselves.

### Step 2: Login (backend + frontend)
- *Backend:* a web login puts the refresh token in a cookie: `HttpOnly; Secure; SameSite=Strict`. The mobile way keeps working. Requests that use the cookie also need a custom header, which other websites can't add: that stops CSRF.
- *Frontend:* login page, logout, and "refresh, then try again" on a 401.
- **Break it first:** open two tabs, let both refresh, watch the login die. Then allow one refresh at a time across tabs (the browser's **Web Locks**), and watch it survive.

**You learn:** the hardest part of any web app, done properly once.

### Step 3: The frame, in two languages
Side menu, top bar, protected routes, and the Arabic/English switch, which mirrors the page.
- Use `ms-4` ("margin at the **start**"), never `ml-4` ("left"): then RTL works by itself.
- Money is in piasters: format it in **one** place, `21782` → `217.82 EGP`.
- Dates are shown in Cairo time.

**You learn:** components, props, layouts, i18n.

### Step 4: Orders (the first real screen)
List with filters and pages, then one order with its history. Buttons: move to the next status, refund.
- Filters live in the **address** (`?status=pending&page=2`), so refresh, back and sharing work.
- The screen offers only moves the backend allows, and still handles its "no": another admin may have been faster.
- A refund asks for confirmation, and a double click must not send two.

**You learn:** server state, loading/empty/error states, mutations.

### Step 5: Products and photos
List, search, create, edit, variants, stock changes. Upload with a progress bar: ask for a link → `PUT` to R2 → "complete" → wait for `ready`.
- **Break it first:** upload from the browser and see the CORS error. Then allow only our site's origin on the bucket.

**You learn:** big forms, validation, uploads.

### Step 6: The rest of the catalog
Categories (a tree), attributes, coupons, hiding reviews (with a new list endpoint). In two parts: first categories and attributes, then coupons and reviews.

- **A coupon has a state:** working, not started, ended, used up, or off. Nobody saves it: it follows from the dates and the count, so it is always true. Our code works it out for one coupon, the database for a whole list, and a test checks that both say the same.
- **"Last day: 31 December" is saved as "ends when 1 January starts, in Cairo".** The screen shows days, the backend knows moments.
- **No delete button for coupons and reviews.** Orders remember their coupon, so it is turned off instead. A review is hidden. Both can be undone, so the dashboard doesn't ask "are you sure?" first.

### Step 7: Overview, users and system
The home page (today's orders and sales, low stock), users, audit log, failed jobs with a retry button. *Backend:* one endpoint with the home page's numbers.

**Part 1 (done): the home page and users.**
- **Home page:** `GET /admin/overview` gives every number in one answer. "Today" is today in Cairo, not on the server. Sales follow the same rule as the daily report: without cancelled and unpaid orders. Then four charts (`GET /admin/overview/charts?days=7|30|90`): sales by day, orders by status, best sellers, and where people buy. One switch changes the days of all four, so they always talk about the same days. Under them: the latest orders, and the sizes that will soon be sold out.
- **Users:** search by name (any Arabic spelling), email or phone, tabs for customers, admins and blocked ones, what each one bought. An admin can **block** somebody (and unblock them later) or delete an account. Both ask first. Making somebody an admin is not in the dashboard, on purpose: one wrong click would give a stranger everything.
- **What blocking does:** all their logins end at once, and the right password answers `403 ACCOUNT_BLOCKED`. Nothing is deleted, and their open orders go on. A wrong password still says only "wrong", so nobody can find out who is blocked.
- **A hole we closed:** an admin could take away their *own* role, or delete (or now block) themselves, and then nobody could open the dashboard. The backend now answers `409 OWN_ACCOUNT`. Another admin can still do it.

**Part 2 (done): the audit log and the failed jobs.**
- **Audit log** (a diary of the shop: who changed what, and when): the backend already wrote it down since Phase 8, but only with ids, like "user 6b2a… changed variant 6b2b…". Nobody can read that. Now it looks up the names when you open the page. It doesn't store them in the line, so a product that got a new name shows its new name. When the thing is deleted, the name in the line itself is used, if there is one.
- **Search** finds a line by the thing (product, customer, coupon code, order number) or by who did it. Phone numbers are left out on purpose: `000001` of an order is also inside many phone numbers.
- **Nobody can change or delete a line,** not even an admin. A diary that you can edit proves nothing.
- **Failed jobs:** a *job* is work that the server does in the background, like sending an email. When it fails, the server tries again by itself, a few times. If that doesn't help, it lands on this page. *Try again* puts it back in the queue. If it fails again, it comes back to the list.
- **Remove** is for jobs that can never work, like an email to an address that doesn't exist. Without it the list would only grow, and then nobody looks at it any more. Both buttons write a line in the audit log.
- **Errors in plain words:** `ECONNREFUSED` becomes "The server couldn't connect. This usually passes: try again." The real error is still in the side panel, for a developer.

### Step 8: Tests that act like an admin
Most tests of the dashboard use a **pretend** backend. They are fast, but they can't notice when the dashboard and the real backend disagree. So a few tests now use the real thing. (done)

**How to run them:** `npm run test:e2e` in `kids-store-web`. About a minute. You need Chrome, Docker, and the backend's folder beside it.

**What it starts:** a *throwaway shop*. Its own MongoDB, Redis and file storage, on other ports, with sample data. At the end everything is deleted. Your own data and your `.env` are never used:
- The backend starts in a folder without a `.env` file, so none of your settings can slip in.
- The database has another port **inside** its container too. A replica set tells the app its own address. If it said `localhost:27018`, the app would connect to *your* database.

**What they check** (in English and in Arabic):
- **Login:** a wrong password, a customer who isn't an admin, a refresh. Two tabs that ask for a new token at the same moment both stay logged in. JavaScript can't read the tokens.
- **A product:** create it, add a photo, cut it, publish it, find it in the list. Then ask the shop's API for it, as a customer would.
- **An order:** a customer buys something, and the admin moves it on until it is delivered. Another order is cancelled, and its pieces go back to the stock.
- **Accessibility:** *axe* (a tool that knows the rules) looks at every page: does every field and button have a name, can the colors be read? One test logs in and confirms an order with only the keyboard.
- **Phones:** no page is wider than the screen.

**What we learned:**
1. **They found a real mistake at once.** The stock button showed "12", but its name was only "Stock of 2 years". A blind person never heard the number.
2. **Our own protection stopped the tests.** The backend allows only so many requests a minute from one address. We didn't switch that off: every test now has its own address, like every admin has.
3. **A test that can't fail proves nothing.** We broke the dashboard on purpose in five places (pale text, links without a name, a skipped order step, a page too wide, photos of the wrong shape). All five were caught.
4. **Keep these few.** One takes seconds, a small test takes milliseconds. Small tests check every detail, these check that the parts fit together.

**On GitHub** they run for every pull request of `kids-store-web`, with the backend's `master`. So when a change needs both, merge the backend first.

### Step 9: Put it online
The dashboard has a real address at **Cloudflare**, and uses the **staging** backend: https://kids-store-dashboard.abdelghafarhelala.workers.dev. Every merge to `main` puts the new version online. (done)

Checked online on 23 December 2026: the login, a photo from upload to product, one counter per visitor (made-up addresses don't help), and the visitor's own address in the audit log.

**How a request travels:**

```
browser ── https://kids-store-dashboard.….workers.dev
   │  pages, scripts    → files at Cloudflare (free, no program runs)
   │  /api/v1/...       → our Worker → Railway's proxy → the backend
   └─ a new photo       → straight to R2
```

A **Worker** is a small program that runs at Cloudflare. Ours does one thing: pass `/api/v1` on to the backend. Online it takes the place of Vite's proxy. So the browser still knows only one address, and the login cookie still works.

**1. Whose request is it?** The backend counts requests per address. But now every request comes from the Worker, so all admins would share one limit. It's like a receptionist who brings every letter: you only ever see the receptionist.
- The Worker writes the visitor's address in a header, `X-Visitor-IP`.
- Anybody can write a header. So it also sends a **secret** that only the two of them know (`PROXY_SECRET` here, `WEB_PROXY_SECRET` in the backend). No secret, not believed.
- *Why not just a higher `TRUST_PROXY`?* The mobile app talks to the backend directly, with one proxy less. Then anybody could make up an address, and get around every limit.

**2. Security headers (CSP).** A **Content Security Policy** is a list for the browser: scripts only from our own site, photos only from our storage. If an attacker gets a script into a page, the browser refuses to run it.

**3. A faster start.** Every screen is its own file now, fetched when you open it. The libraries have their own file too.

**4. New versions.** A new version has new file names, and the old files are gone. A tab that was open all day can't find them. It then loads the page again by itself, once.

**5. Tests.** The browser tests now run the dashboard on Cloudflare's own engine, with the Worker and the headers. If the browser blocks anything because of the CSP, the test fails.

**What we learned:**
1. **A test can pass for the wrong reason.** One compared "not a number" with "not a number", and was green before the feature existed. Always see a new test fail first.
2. **A test must clean up before itself.** The new limit test failed in the full run: earlier runs had used up the hour's limit.
3. **Measure online, don't assume.** Two things were wrong on staging, and nothing showed an error: the secret was not the same in both places, and `TRUST_PROXY=1` counted Railway's machines instead of people. We found both by watching one number, `x-ratelimit-remaining`. How to check it: [17-staging-free.md](./17-staging-free.md), "Is `TRUST_PROXY` right?".
4. **Try it with old data too.** Every test made a new product, and adding a photo always worked. Online, the first try was on a sample product, whose picture is shared with others: refused. A product may now always keep the pictures it already shows.

---

## Traps to remember

1. **Hiding is not protecting.** Every rule must also be in the backend. It already is: don't weaken it for a screen.
2. **Everything in `VITE_...` is public.** It ends up in files anyone can read. Never a secret there.
3. **Don't copy server state into `useState`.** Then there are two truths, and one is old.
4. **Never test against staging by accident.** On your Mac, the dashboard talks to `localhost`.
5. **A blank page is a bug.** Every screen has four faces: loading, empty, error, data.

## Done when

- [x] An admin can log in, stay logged in with several tabs open, and log out
- [x] The refresh token can't be read by JavaScript
- [x] Every screen works in Arabic (RTL) and English
- [x] Orders: filter, open, change status, refund
- [x] Products: create, edit, change stock, upload a photo from the browser
- [x] Coupons, categories, attributes, reviews, users, audit log and jobs have screens
- [x] A Playwright test does the main path in a real browser, in CI
- [x] It runs online against staging, and the rate limits still count each person separately

## After this: the website

Its own guide: Next.js, pages Google can read, guest cart that becomes the customer's cart after login, checkout with XPay, Arabic product names (Decision 4), and the two pages our emails already link to: `/verify-email` and `/reset-password`.
