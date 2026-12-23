# Design system: Soghanan (صغنن)

> The rules every screen follows, for the website and the dashboard. Google Stitch and other design tools can read this file. The name is temporary: see `packages/brand` in the [dashboard guide](../frontend-1-dashboard.md).

## What this is

An online shop for children's clothes in Egypt, from newborn to 7 years. Two sites share one look:

- **Website**: for parents, mostly on phones. Egyptian Arabic, right to left. Warm and playful.
- **Dashboard**: for the shop's staff, mostly on computers. English, left to right. Calm and dense.

The feeling: clean, soft, cheerful. Lots of empty space. The clothes bring the color, not the page.

## Colors

| Role | Color | Used for |
|---|---|---|
| Primary | `#0F766E` teal | Main buttons, links, the chosen option. White text on it |
| Accent | `#FFC94A` yellow | Banners and small highlights. Dark text on it, **never white** |
| Sale | `#C93B4A` coral | Discount prices, delete buttons, errors |
| Background | `#FFF9F0` cream | The page |
| Surface | `#FFFFFF` white | Cards, forms, tables |
| Text | `#2A2438` dark plum | Titles and body |
| Muted text | `#6B6478` | Less important text |
| Border | `#F0E6D8` | Thin lines around cards |

**The dashboard is white and grey instead of cream** (the website became white too, see below): page `#F9FBFC`, cards white, table header `#F9F9F9`, borders `#E5E7EB`, chosen or hovered rows and neutral labels `#F3F5F7`. Everything else is the same. In the code: `packages/brand/src/dashboard.css`.

Status labels (background / text): waiting `#FFF0C7` / `#5C4300`, good `#DDF1EC` / `#0B4F4A`, bad `#FBE3E1` / `#7D1F2A`, finished or neutral `#ECEAF0` / `#2A2438`. A label always has a word, never only a color.

### The website's own colors (December 2026)

The website now replaces some colors of the table above. The dashboard keeps its own.

| Role | Color | Used for |
|---|---|---|
| Page | `#FFFFFF` white, not cream | Behind everything |
| Lines | `#E9E6EE` | Thin lines around cards |
| Highlight | `#BFE3F7` sky blue, not yellow | Banner, soft areas, "on its way". Dark text on it, **never white** |
| Yellow | `#FFC94A` | Only rating stars, the ruler's marker and the banner's letters |
| Banner button | `#FF8A65` orange, dark text | Only on the home banner |

Each age has a color, the same on every page: 0-3 months `#FFF1C9`, 3-6 months `#FBE1EA`, 6-12 months `#D9F2E6`, 1-3 years `#FFE1D6`, 3-7 years `#E9E2FA`. A size takes the color of its age. The words are always there too: never only a color.

The **growth ruler** (a height ruler with the ages beside it) is the shop's sign: home page, product sizes, "which size?" and a child's page.

## Fonts

- Titles, prices and the logo: **Baloo Bhaijaan 2**, semi-bold (600), never bolder.
- Everything else: **IBM Plex Sans Arabic**.
- Website body text is at least 16px, dashboard 14px. Digits are always 0-9.

## Shapes

- Website: cards 16px corners, main buttons fully round, at least 44px tall.
- Dashboard: cards 12px, buttons and fields 8px.
- Thin borders, no heavy shadows, no gradients, no glass effect.
- **Product photos are always 4:5** (a little taller than wide): dashboard, website and mobile app. The dashboard cuts each photo to this shape before the upload. The mobile app should do the same: the backend does not check the shape.

## Layout

- Phone first, 390px wide: two products per row. Computer: four per row.
- Arabic pages are fully mirrored: menu on the right, "back" arrows point right.
- Dashboard: side menu 240px, then a wide content area. Tables for lists. The menu can shrink to icons only (80px). The account, language and log out are behind a gear at its end.
- Dashboard lists all look the same (products, orders, categories, attributes, coupons, reviews): four number cards, then search and a "Filters" button above the table. The filters slide in from the end side (right in English, left in Arabic). The last column has the actions: view, edit, delete for a product; view, next step, cancel for an order (an order is a record: never edited or deleted). The action icons always have their colour: look blue, edit or return amber, next step green, delete or cancel red, grey when not possible. The filter used most is a row of tabs on top of the search card (orders: status): a green line under the chosen one, and beside each name how many the list would show. On categories the tabs are the main categories, and the chosen one has a soft green card of its own above the white table of what is inside it. Dates can be next to the search. A list with only one other filter (categories: with products or empty) has no "Filters" button: that filter is a dropdown next to the search, on phones too. Both work at once, the rest waits for "Apply" in the panel. The search has a magnifier and says inside the box what it searches in. "Clear filters" is soft red. On phones Filters and Clear are icons in the same row as the search, and the dates are only in the panel. A column head that sorts has an arrow. Viewing opens a side panel over the list, editing is a screen of its own. Side panels slide in and out (250 ms; not when the device asks for less movement).
- Categories: the main ones are the tabs (like the status of orders), with how many are inside each. The table lists what is inside the chosen one; "All" lists everything inside, with a column that says where. A chosen main category shows above the table with its own buttons: add inside, edit, delete. Adding and editing happen in the side panel; closing it with unsaved words asks first. Something that is still in use has no "Delete" button: the window says what uses it.
- Coupons and reviews: tabs for the state (coupons) or shown/hidden (reviews), and one dropdown next to the search (kind of discount, stars). They are never deleted: a red button turns a coupon off or hides a review, a green one brings it back, at once and without a question. A coupon's form is in the side panel; "used 40 of 100" has a bar.
- Users: tabs for customers, admins and blocked ones, one dropdown (email confirmed or not). Blocking (amber) and deleting (red) always ask first, unblocking (green) too; on your own row they are grey. There is no "make admin" button.
- Home page: four cards (the two that wait for somebody are links to the list with exactly those), four charts, then the latest orders beside the sizes running low.
- Charts: one switch for the days (7, 30, 90) above all of them, never one per chart. One measure is one colour (green); a status doesn't get its own. By day: columns, at most 24px wide, three thin lines behind them, a small white box with the numbers of the day under the mouse, finger or arrow keys. By name: a bar under each name with its number written out, and the row leads to the list it is about. In Arabic the days run from right to left.

## Words

- Website: Egyptian Arabic, as people speak, addressed to a mother: `ضيفي للسلة`, `بتدوّري على إيه؟`. No formal Arabic. No English headings.
- Prices: `270 جنيه` on the website, `EGP 270` in the dashboard.
- Sizes are ages in words: `من 6 لـ 12 شهر`, never `size 12`.
- Short product names: `بيجامة قطن دبدوب`.

## Never

- Fake pressure: "11 people are watching", countdown clocks.
- Features the shop doesn't have: gift cards, points, installments, chat, same-day delivery.
- Photos, logos or texts from other shops.
