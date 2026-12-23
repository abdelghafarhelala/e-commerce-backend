# Screens: what to follow, what to fix

Drawn with Google Stitch in December 2026. Follow them for **layout and order**. Where a picture and [DESIGN.md](../DESIGN.md) disagree, **DESIGN.md wins**. All names, orders and photos in them are invented.

## In every screen

- The page is cream `#FFF9F0`. Checkout, overview, one order, products and login were drawn on grey by mistake.
- One side menu and one top bar for the whole dashboard. The drawings differ a little: follow D2.
- The top bar shows the page's title, not the shop's name.
- Coral is `#C93B4A`. Some drawings use a brighter red.

## Screen by screen

| Screen | Fix while building |
|---|---|
| W1 home | One "pajamas" photo shows folded fabric |
| W2 list | `تصفية النتائج` is formal Arabic: use `فلتر`. Ages must be the same list as on the home page. The chosen color must also appear as a removable label |
| W3 product | Add the heart button. Several photos need several dots |
| W4 cart | The `فعّلي` button sticks out of its card: it goes inside. The empty cart is its own state, never under a full one |
| W5 checkout | Nothing beyond the background |
| D1 overview | Nothing beyond the background |
| D2 orders | Order numbers on one line. No "v2.4". Counts beside each status need backend work, or leave them out |
| D3 one order | The refund dialog opens over the page |
| D4 products | One font: this one was drawn with another. It offers search by SKU, but the backend searches by name only |
| D5 edit product | The save bar hides the "Variants" title and "Add variant": leave space under the content. The photo limit is the backend's (`UPLOAD_MAX_BYTES`, 10 MB by default), not 5 MB |
| D6 login | Cream background, one font |

## The website, second design (`S01` to `S35`)

Drawn in Stitch in December 2026 from [stitch-website.md](../stitch-website.md). They **replace W1 to W5**. `S01` to `S23` are the phone, `S24` to `S26` only the app, `S27` and `S28` English, `S31` to `S35` the computer. All names, prices, reviews and photos in them are invented.

| Screen | Fix while building |
|---|---|
| All | Stars are yellow, never pale blue. "في الطريق" is blue, not pink. One name for each category (`سلوبيت`, `أطقم`, `مستلزمات`) |
| S01, S27 home | The button hides the children's boots: move them up |
| S01, S25, S31 ages | "1-3" then "4-7" forgets a child of 3 and a half: the last group is "3-7 سنين" |
| S05 filter | The blue circle says "أصفر" and the pink one "سماوي". Sizes are the real ones, as in S32 |
| S12, S35 address | The arrow of the governorate field sits on top of the word |
| S15 orders | A delivered order also needs "بدّلي أو رجّعي" (with Step 13) |
| S24 app | The three children of the banner instead of a photo |
| S31 home | Invented promises: 24-48 hours, free returns, 4.8 from 1,200 orders, 100% Egyptian cotton |
| S31 to S33 footer | "فروعنا", Vodafone Cash and InstaPay only if they are true |
