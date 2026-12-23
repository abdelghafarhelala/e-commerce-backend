# Prompts for Google Stitch

**Google Stitch** draws screens from a written description. We use its pictures as a **guide**, then build the screens ourselves in React.

## How to use this page

1. Open [stitch.withgoogle.com](https://stitch.withgoogle.com) and start a new project.
2. Give it [DESIGN.md](./DESIGN.md) as the design rules. If you see no place for that, paste its text before the first prompt.
3. Paste **one** prompt at a time. One screen per prompt gives better results.
4. To fix something, ask for one small change: "make the photo larger". Don't start again.
5. Start with **W1, W3 and D2**. If those three look right, the rest will follow.

Use the **mobile** size for W prompts and **web** for D prompts.

## Website (phone, Egyptian Arabic, right to left)

> **Replaced** by [stitch-website.md](./stitch-website.md): a new look, more screens, the app and the computer. W1 to W5 stay here as history.

### W1. Home
```
Mobile home page, 390px wide, for an Egyptian children's clothes shop called "صغنن". All text in Egyptian Arabic, right-to-left layout, menu icon on the right.
From top to bottom:
1. Thin teal bar: "الشحن علينا لو طلبك 1000 جنيه أو أكتر"
2. Header: menu, logo "صغنن", cart icon with a count
3. Large search box: "بتدوّري على إيه؟"
4. Yellow banner with a child's photo: "هدوم الشتا وصلت", button "اتفرّجي دلوقتي"
5. Title "عنده كام سنة؟" and round age buttons: "0-3 شهور", "3-6 شهور", "6-12 شهر", "1-3 سنين", "4-7 سنين"
6. Round category photos: "سلوبيت", "بيجامات", "خروج", "أطقم", "مستلزمات"
7. Title "وصل جديد" and product cards, two per row: square photo, heart button, short name, price "270 جنيه". One card has a coral sale price beside the old price crossed out
8. Three promises with icons: "ادفعي عند الاستلام", "شحن مجاني من 1000 جنيه", "صور حقيقية"
9. Bottom bar: "الرئيسية", "الأقسام", "المفضلة", "حسابي"
```

### W2. Product list
```
Mobile product list page, Egyptian Arabic, right-to-left. Title "بيجامات" with "48 منتج". A sticky row with two buttons: "فلتر" and "ترتيب". Chosen filters as small removable labels: "من 1 لـ 3 سنين", "أقل من 300 جنيه". Product cards two per row, some with a coral discount label "-10%", one marked "خلص" with a faded photo.
Also show the filter panel open from the bottom: age, color dots, price range, "المتاح بس" switch, and buttons "اعرضي 48 منتج" and "امسحي الكل".
```

### W3. Product page
```
Mobile product page, Egyptian Arabic, right-to-left. Large photo with small dots under it. Name "بيجامة قطن دبدوب", rating 4.6 with "23 تقييم". Coral price "270 جنيه", old price "300 جنيه" crossed out.
Color choice as dots with the color's name. Title "المقاس" with large buttons: "من 3 لـ 6 شهور", "من 6 لـ 12 شهر" (selected), "من 1 لـ 2 سنة" (sold out: faded with a line through it), and a link "أعرف المقاس إزاي؟". Small text "فاضل 2 بس".
Then: "ادفعي عند الاستلام", "الشحن 50 جنيه، ومجاني من 1000 جنيه". Then closed sections: "الوصف", "الخامة والغسيل", "التقييمات".
Fixed at the bottom: quantity and a large teal button "ضيفي للسلة".
```

### W4. Cart
```
Mobile cart page, Egyptian Arabic, right-to-left. Title "سلتك" with "3 حاجات". Each line: small photo, name, "من 6 لـ 12 شهر، لبني", price, minus/plus quantity, remove icon. One line has a yellow note: "السعر اتغيّر من 250 لـ 270 جنيه". A progress bar: "فاضلك 190 جنيه والشحن يبقى علينا". A coupon field "عندك كود خصم؟" with "فعّلي". Summary: "المنتجات 810 جنيه", "الشحن 50 جنيه", "الإجمالي 860 جنيه". Fixed teal button: "كمّلي الطلب".
Also show the empty cart: a friendly drawing, "سلتك لسه فاضية", button "يلا نتفرّج".
```

### W5. Checkout
```
Mobile checkout on one page, Egyptian Arabic, right-to-left. Three numbered white cards:
1. "هنوصّل فين؟": saved address card (name, phone, Cairo address) and "ضيفي عنوان جديد"
2. "هتدفعي إزاي؟": two large choices: "كاش عند الاستلام" (selected) and "بالكارت"
3. "طلبك": small photos, "المنتجات 810 جنيه", "الشحن 50 جنيه", "الإجمالي 860 جنيه"
Fixed teal button: "أكّدي الطلب، 860 جنيه".
Do not draw any card number fields: card payment opens on the payment company's own page.
```

## Dashboard (computer, English, left to right)

Every dashboard prompt starts with this:

```
Desktop admin dashboard, 1440px wide, in English, left-to-right, for a children's clothes shop called "Soghanan". Cream page, white cards, calm and dense. Side menu 240px: Overview, Orders, Products, Categories, Attributes, Coupons, Reviews, Users, Audit log, Jobs. Top bar: page title, language switch "EN / ع", admin menu.
```

### D1. Overview
```
Overview page. Four number cards: "Orders today 24", "Sales today EGP 9,480", "Waiting for confirmation 7", "Low stock 5". Left: "Latest orders" table with number, customer, total, status. Right: "Low stock" list with photo, product, size, "2 left".
```

### D2. Orders
```
Orders page. Filter tabs: All, Awaiting payment, Pending, Confirmed, Processing, Shipped, Delivered, Cancelled, Returned. A search box for order number or customer email, and a date range filter. Table: Order (like ORD-2026-000001), Date, Customer, Total in EGP, Payment method (Cash on delivery or Card), Payment (Unpaid, Paid, Refund pending, Refunded), Status as a colored label. Pages at the bottom.
Under it, show three small versions of the table: loading with grey bars, empty with "No orders match these filters" and a "Clear filters" button, and an error with a "Try again" button.
```

### D3. One order
```
Page for order ORD-2026-000001. Header: number, status label "Confirmed", main button "Move to processing", second button "Cancel order". Left wide column: items table (photo, name, age size, color, quantity, price), then subtotal, coupon discount, shipping, total. Right column cards: Customer, Delivery address, Payment (Card, Paid, "Refund" button), and History as a timeline with who changed the status and when.
Also show the refund dialog: the amount, a warning that this returns the customer's money, buttons "Refund EGP 860" in coral and "Keep payment".
```

### D4. Products
```
Products page. Search box, filters for status and category, button "Add product". Table: photo, name, category, price range, stock (coral text when low), status label (Draft, Published, Archived), last change.
```

### D5. Edit product
```
Edit product page. Left wide column cards: "Details" (name, description, category, brand), "Photos" (grid of photos, one marked Cover, one uploading with a progress bar at 60%, one with the error "File is not an image", and a drop area), "Variants" table (size, color, SKU, price, stock, active switch, "Add variant"). Right column: "Status" (Draft, Published, Archived), "Discount" (type percent or amount, value). Bar at the bottom: "You have unsaved changes", "Discard", "Save".
```

### D6. Login
```
Login page, no side menu. Centered white card on cream: logo "Soghanan", email, password with a show button, teal button "Log in", language switch. Show the error state too: "Email or password is wrong."
```

## Checking a drawing before we say yes

- [ ] Is the Arabic Egyptian, spelled right, with joined letters? Drawing tools make mistakes here
- [ ] Is the Arabic page really mirrored?
- [ ] Does it show only things our shop can do?
- [ ] Can you read every text easily, also in sunlight on a phone?
- [ ] Would you know what to press without thinking?

## What we take from it, and what we don't

We take the **layout, order and feeling**. We don't copy its code into the project: that code has fixed colors and texts typed inside, but ours must come from `packages/brand` and `packages/i18n`, and work with a keyboard.

Save each picture you approve as `docs/design/screens/W1-home.png`, `D2-orders.png`, and so on. That picture is the guide while building.

Two things in the website drawings need backend work first: the filter by age and color, and Arabic product names.
