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
