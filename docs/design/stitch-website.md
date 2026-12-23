# The website and the app: prompts for Google Stitch

These prompts draw the whole shop as customers see it: phone, app and computer. They replace W1 to W5 in [stitch-prompts.md](./stitch-prompts.md).

## How to use this page

1. Open [stitch.withgoogle.com](https://stitch.withgoogle.com), start a **new** project and choose **mobile** (App).
2. Paste **prompt 1**. It sets the style and draws the home page. Don't continue until you love it: every other screen copies it.
3. Paste the next prompts **one at a time, in the same project**. A very long prompt makes Stitch leave parts out, so each one has at most three screens.
4. To fix something, ask for **one** change: "On the product page, make the photo taller. Change nothing else."
5. For prompts 12 to 15, switch to **web** (computer).
6. Stitch makes mistakes in Arabic. Don't fight over one wrong letter: the real texts are typed in our code.

## The idea

**Every family has a door frame with pencil marks showing how the child grew.** That is our shop's own sign: the **growth ruler**. "صغنن" means tiny, and small children keep growing.

It is also useful. The hardest question when buying children's clothes online is "will it fit?". So the ruler appears in three places only: choosing an age (home), choosing a size (product) and the child's own page. Everything around it stays quiet.

The second idea is **"عيالي"** (my kids): a mother saves her child's birthday and height once. After that, the shop shows what fits.

## What we learned from other shops

Looked at on a phone in December 2026. We take ideas, never their photos, texts or logos.

| Shop | What it does | What we do with it |
|---|---|---|
| Carter's (USA) | Splits categories by age and by girl/boy. Big search box under the logo | Age first, then girl/boy. Search always visible |
| Mini Rodini (Sweden) | One strong color and one story on the first screen, nothing else | One story at the top, not five moving banners |
| MORI (UK) | A small friendly character. Delivery, returns and gift wrap in short lines | A small chick in empty pages. Short promises |
| FirstCry (India) | Writes the age on every collection ("0-2Y") | An age on every banner and product card |
| Mumzworld (UAE) | Arabic, bottom bar, "deliver to" at the top | Bottom bar. Delivery price for her own governorate |
| Panda (Egypt) | The banner is a small 3D world: children cut out, big sticker letters, clouds, stitched edges | Our own world with the growth ruler in it. Made again for phones, so the words stay large |
| LC Waikiki (Egypt) | Arabic, large photos, the cart inside the bottom bar | Cart in the bottom bar, near the thumb |

Research on clothes shops ([Baymard](https://baymard.com/blog/apparel-5-best-practices)) adds: sizes as buttons and not in a dropdown, a size guide in centimeters beside them, the size filter first, and reviews that say whether it runs small or large.

**What we leave out on purpose:** countdown clocks, "11 people are watching", pop-ups asking for an email, banners that move by themselves, pink for girls and blue for boys.

---

## Phone

### 1. The style, and the home page

```
Design a children's clothing shop for Egypt called "صغنن" (it means "tiny"), for newborns to 7 years. Mobile, 390px wide, long scrolling page. The user is an Egyptian mother holding a baby, using one hand. All text is Egyptian Arabic, right-to-left and fully mirrored. Digits are 0-9.

STYLE (use it on every screen of this project)
Mood: a bright, tidy child's room. White space, big real photos, few colors. Playful in one place, calm everywhere else.
Colors: page white #FFFFFF, text dark plum #2A2438, secondary text #6B6478, thin lines #E9E6EE. Main buttons and links teal #0F766E with white text. Sky blue #BFE3F7 is the brand's highlight area (banners, flags, special cards), always with dark plum text, never white or teal text. Sunny yellow #FFC94A only for the growth ruler and the banner letters. Coral #C93B4A only for sale prices and errors.
Each age has its own soft background: 0-3 months butter #FFF1C9, 3-6 months rose #FBE1EA, 6-12 months mint #D9F2E6, 1-3 years peach #FFE1D6, 4-7 years lilac #E9E2FA.
Fonts: "Baloo Bhaijaan 2" semi-bold for titles and prices, "IBM Plex Sans Arabic" for the rest. Body 16px. Never extra bold.
Shapes: photos always 4:5 portrait with 16px corners. Full-width pill buttons 52px tall. No shadows, gradients or glass, except in the big home banner. Simple rounded line icons.
Photos: natural daylight, happy fully dressed Egyptian children playing, or clothes laid flat on a plain light background.
SIGNATURE: the "growth ruler", like pencil marks on a door frame: a thin plum line with small tick marks and centimeter numbers. Use it only where I ask.

HOME PAGE, top to bottom
1. Header: logo "صغنن" on the right, heart and bell icons on the left. Under it a full-width search field: "بتدوّري على إيه؟"
2. Big banner, full width, 520px tall: a cheerful 3D winter world in sky blue with snowy hills. Two friendly 3D cartoon children (like a modern animated film), in winter hats and puffer jackets, stand beside a giant yellow wooden growth ruler. Large playful sticker letters "شتا دافي لصغننك", white and yellow with a thick dark teal outline. A small stitched label "من يوم لـ 7 سنين", button "شوفي لبس الشتا". The words are real text, not part of the picture
3. Title "طوله قد إيه؟". The growth ruler, horizontal, from 50 to 122 cm, starting on the right. Five colored blocks stand on it like steps, each taller than the one before: "0-3 شهور", "3-6 شهور", "6-12 شهر", "1-3 سنين", "4-7 سنين". The third is selected with a teal outline
4. Three pills: "الكل", "بنات", "ولاد". Then six category tiles, three per row, each a clothes photo with its name: "سلوبيت", "بيجامات", "خروج", "أطقم", "جواكت", "مستلزمات"
5. Title "وصل جديد", link "شوفي الكل". Four product cards, two per row: 4:5 photo with a heart, name, small age text, price. Example: "بيجامة قطن دبدوب", "من 6 لـ 12 شهر", "270 جنيه" in coral beside "300" crossed out
6. Title "لكل مناسبة": two wide photo cards, "هدايا السبوع" and "لبس العيد"
7. Three short promises with icons: "ادفعي لما تستلمي", "بدّلي المقاس بسهولة", "الشحن علينا من 1000 جنيه"
8. Fixed bottom bar, five items: "الرئيسية" (active), "الأقسام", "السلة" with badge 2, "المفضلة", "حسابي"
```

### 2. Categories and search

```
Same project, same style, mobile, Egyptian Arabic, right-to-left. Draw 2 screens.

SCREEN A, "الأقسام": title and search field. Under it the five ages as one scrolling row of colored pills; "6-12 شهر" is selected. Then three pills "الكل", "بنات", "ولاد". Then a list of large rows, each with a photo, a name and a count: "سلوبيت 48", "بيجامات 36", "خروج 52", "أطقم 29", "جواكت 18", "مستلزمات 40". At the end, a sky blue row "هدايا السبوع". Bottom bar with "الأقسام" active.

SCREEN B, search while typing: the field contains "بيجا" with a clear button and a "رجوع" arrow pointing right. Suggestions with the typed part in teal: "بيجامات", "بيجامة قطن دبدوب", "بيجامة شتوي". Then three small product rows with photo, name and price. Then "بحثتي قبل كده" with two old searches and "امسحي". The phone keyboard is not drawn.
```

### 3. Product list and filters

```
Same project, same style, mobile, Egyptian Arabic, right-to-left. Draw 2 screens.

SCREEN A, product list: header with back arrow, title "بيجامات", "36 منتج". A sticky row: a "فلتر" button with badge 2, a "الترتيب" button, then removable pills "مقاس ياسين: 6-12 شهر" with a small child icon, and "أقل من 300 جنيه". Six product cards, two per row: 4:5 photo, heart, name, age range, price, and three small color dots with "+2". One card has a small coral label "خصم 10%". One is sold out: faded photo, label "خلص", and the link "قوليلي لما يرجع". Between the rows, one full-width mint strip: "مش عارفة المقاس؟ قيسيه في دقيقة". Bottom bar.

SCREEN B, the filter panel sliding up over the same page, almost full height. Order matters: 1) "المقاس" open, as a grid of large age buttons, two selected. 2) "لـ مين؟": "بنت", "ولد", "الاتنين". 3) "اللون": ten color circles with names, one checked. 4) "السعر": a slider from "50" to "900 جنيه". 5) "الموسم": "صيفي", "شتوي". 6) switch "الموجود بس", on. Fixed at the bottom: large teal button "اعرضي 14 منتج" and text button "امسحي الكل".
```

### 4. Product page

```
Same project, same style, mobile, one long screen, Egyptian Arabic, right-to-left. This page must sell.

1. Photo area edge to edge, 4:5, a baby wearing teddy-bear cotton pajamas. Over it: back arrow, share and heart in white circles, photo counter "1/6". Under it a row of five small photos: front, back, fabric close-up, on a child, laid flat.
2. Name "بيجامة قطن دبدوب". Stars "4.6" with link "23 تقييم". Price "270 جنيه" large in coral, "300" crossed out, label "وفّرتي 30 جنيه".
3. "اللون: عسلي" with four small 4:5 photos of the pajamas in each color; the first is outlined in teal.
4. "المقاس" with link "أعرف المقاس إزاي؟". Here the growth ruler, horizontal, starting on the right. On it five large size buttons, each with an age and centimeters: "3-6 شهور / 62-68 سم", "6-9 شهور / 68-74 سم" (selected), "9-12 شهر / 74-80 سم", "12-18 شهر / 80-86 سم" (sold out: faded with a line through it), "18-24 شهر / 86-92 سم". Above the selected one a little sky blue flag: "مقاس ياسين".
5. A mint line: "أغلب الأمهات قالوا: المقاس مظبوط".
6. White card with three rows: "يوصلك الحد أو الاتنين، القاهرة 50 جنيه", "ادفعي لما تستلمي", "بدّلي المقاس خلال 14 يوم".
7. "كمّلي الطقم": three small products with plus signs between them, the total "640 جنيه", button "ضيفي الطقم كله".
8. Closed sections: "الوصف", "الخامة والغسيل", "المقاسات بالسنتي".
9. "رأي الأمهات": large "4.6", a bar from "صغير" through "مظبوط" to "كبير" with the mark in the middle, a row of customer photos, and one review: stars, "أم ياسين", "عنده 8 شهور، 71 سم، أخد 6-9 شهور", two lines of text.
10. "ممكن يعجبك كمان": two product cards.
Fixed at the bottom instead of the bottom bar: a wide teal button "ضيفي للسلة، 270 جنيه".
```

### 5. Finding the size

```
Same project, same style, mobile, Egyptian Arabic, right-to-left. Draw 3 screens: panels sliding up over the product page.

SCREEN A, "نعرف مقاسه في دقيقة": a tall vertical growth ruler fills the right half, from 50 to 122 cm, with a teal handle at 71 cm. Beside it a simple flat drawing of a baby lying next to the ruler. On the left: "طوله 71 سم", "وزنه 8.5 كيلو" with minus and plus, "عنده 8 شهور". Teal button "اعرفي المقاس".

SCREEN B, the answer: large "6-9 شهور" on mint, text "هيبقى مظبوط دلوقتي". A second choice below: "9-12 شهر: واسع شوية، ويعيش معاه أكتر". Buttons "اختاري 6-9 شهور" and "احفظي المقاس باسم ياسين".

SCREEN C, "المقاسات بالسنتي": a clear table with columns "المقاس", "الطول", "الصدر", "طول البنطلون", five rows, the chosen row in mint. Under it "تقيسي إزاي؟" with three small line drawings: height, chest, leg. At the end a link "لسه محتارة؟ كلّمينا واتساب".
```

### 6. Cart

```
Same project, same style, mobile, Egyptian Arabic, right-to-left. Draw 2 screens.

SCREEN A, "سلتك": "3 حاجات". A progress line: "فاضلك 190 جنيه والشحن يبقى علينا", filled to 81%. Three items, each with a 4:5 photo, name, "6-9 شهور، عسلي", price, minus/plus and a small remove icon: 270, 320 and 220 جنيه. The second has a soft yellow note: "فاضل قطعة واحدة". A row with a switch: "دي هدية؟ نغلّفها ونكتب كارت". A closed row "عندك كود خصم؟". Summary: "المنتجات 810 جنيه", "الشحن للقاهرة 50 جنيه", "الإجمالي 860 جنيه". Fixed at the bottom: the total and the teal button "كمّلي الطلب".

SCREEN B, empty cart: a small friendly yellow chick looking into an empty bag, "سلتك لسه فاضية", button "شوفي الجديد", then "من المفضلة" with two product cards. Bottom bar with "السلة" active.
```

### 7. Checkout and thank you

```
Same project, same style, mobile, Egyptian Arabic, right-to-left. Draw 3 screens. No bottom bar. Fewest possible fields: she can buy without an account.

SCREEN A, "هنوصّل فين؟": small header with back arrow and "خطوة 1 من 2". A quiet line "عندك حساب؟ ادخلي". Fields with labels above them: "الاسم", "رقم الموبايل" (hint: "المندوب هيكلّمك عليه"), "المحافظة" (chosen: القاهرة), "المنطقة", "الشارع والعمارة", "علامة مميزة (لو حابة)". One field shows an error in coral: "الرقم لازم يكون 11 رقم". Mint line: "يوصلك الحد أو الاتنين". Fixed teal button "كمّلي للدفع".

SCREEN B, "هتدفعي إزاي؟", "خطوة 2 من 2": three large choice cards with icons: "كاش لما تستلمي" (selected), "كارت", "محفظة موبايل". Below, a white card "طلبك": three small photos, address with "غيّري", and the lines 810, 50, and "الإجمالي 860 جنيه". Fixed teal button "أكّدي الطلب، 860 جنيه". Do not draw card number fields: the card page belongs to the payment company.

SCREEN C, thank you: the small yellow chick holding a gift box, "طلبك وصلنا!", "رقم الطلب ORD-2026-000001", "هنكلّمك على 0100 000 0000 نأكّد معاكي". A simple four-step line. Buttons "تابعي الطلب" and "كمّلي تسوّق". A soft card: "اعملي حساب بضغطة، واحفظي مقاس صغننك".
```

### 8. Orders, tracking, changing a size

```
Same project, same style, mobile, Egyptian Arabic, right-to-left. Draw 3 screens.

SCREEN A, "طلباتي": two tabs "الحالية" and "القديمة". Three white cards, each with small photos, order number, date, total and a status label with a word: "في الطريق" (sky), "بنجهّزه" (butter), "اتسلّم" (mint). Button on the delivered one: "اطلبي تاني".

SCREEN B, one order: "في الطريق ليكي", "يوصلك الحد 27 ديسمبر". A vertical line with five steps, done ones in teal with a time: "استلمنا الطلب", "أكّدناه", "بنجهّزه", "في الطريق", "وصل". Then the items, the address, "كاش لما تستلمي: 860 جنيه". Buttons "كلّمينا واتساب" and a quiet "إلغاء الطلب".

SCREEN C, "بدّلي أو رجّعي": the item with its photo. Question "إيه المشكلة؟" with large choices: "صغير", "كبير", "مش زي الصورة", "غيّرت رأيي". "صغير" is selected, so a mint card offers: "نبعتلك 9-12 شهر بداله؟". Below "المندوب ياخد القديم ويسلّمك الجديد". Teal button "ابعتي طلب التبديل", quiet link "عايزة أرجّعه وآخد فلوسي".
```

### 9. My kids, and the account

```
Same project, same style, mobile, Egyptian Arabic, right-to-left. Draw 3 screens.

SCREEN A, "عيالي": two large cards in their age colors, each with a round simple animal picture (not a photo of a child), a name, age and size: "ياسين، 8 شهور، مقاسه 6-9 شهور" on mint and "ليلى، 3 سنين، مقاسها 3-4 سنين" on peach. Each has a button "شوفي اللي على مقاسه" or "على مقاسها". Below, a dashed card "ضيفي طفل".

SCREEN B, the page of ياسين: mint header with name and age. A tall growth ruler like a door frame with three pencil marks and dates: "62 سم، يونيو", "67 سم، سبتمبر", "71 سم، ديسمبر". Button "سجّلي طوله دلوقتي". A yellow note: "قرّب يكبر على 6-9 شهور. المقاس الجاي 9-12 شهر". Then "على مقاسه" with two product cards.

SCREEN C, "حسابي": greeting "أهلاً يا سارة". Large rows with icons: "طلباتي", "عيالي", "المفضلة", "عناويني", "تقييماتي", "اللغة: عربي", "مساعدة", "سياسة التبديل والترجيع", "خروج". Bottom bar with "حسابي" active.
```

### 10. Login, favourites, and when something goes wrong

```
Same project, same style, mobile, Egyptian Arabic, right-to-left. Draw 3 screens.

SCREEN A, login as a panel sliding up over the page: "أهلاً بيكي", one field "الموبايل أو الإيميل", button "كمّلي", then "أو", button "كمّلي بجوجل", and a quiet link "كمّلي من غير حساب".

SCREEN B, "المفضلة": filter pills "الكل", "ياسين", "ليلى". Four product cards, two per row, each with a small teal button "ضيفي للسلة". One has the note "سعره نزل 40 جنيه". One is sold out with "قوليلي لما يرجع".

SCREEN C, three small states stacked and separated by titles: 1) search without results: the yellow chick with a magnifier, "ملقيناش حاجة بالاسم ده", three suggestion pills. 2) no internet: "النت فاصل", button "جرّبي تاني". 3) loading: product cards as soft grey shapes.
```

### 11. Only in the app

```
Same project, same style, a native mobile app (iOS and Android), Egyptian Arabic, right-to-left. Draw 3 screens.

SCREEN A, first opening: the sky blue winter world of the home banner, the logo "صغنن" large, the same three 3D children beside the giant ruler, "لبس على مقاس صغننك، وهو بيكبر". Buttons "يلا نبدأ" and "English". A small line "عندي حساب".

SCREEN B, "عنده كام سنة؟": the vertical growth ruler with the five colored age blocks as steps, one selected, field "اسمه إيه؟ (لو حابة)", choices "ولد", "بنت", "لسه جاي في الطريق". Button "ورّيني لبسه", quiet link "بعدين".

SCREEN C, the app's home for a mother we know: "صباح الخير يا سارة". Tabs with round animal pictures: "ياسين" (selected) and "ليلى". A mint card: "ياسين بقى 8 شهور", with a tiny growth ruler and "على مقاسه دلوقتي 64 حاجة". A card "طلبك في الطريق، يوصلك الحد". Then "جديد على مقاسه" as large cards to swipe, then "كمّلي الطقم اللي اشتريتيه". The five-item bottom bar.
```

## Computer

### 12. Home page

```
Same shop, same style, now a DESKTOP website, 1440px wide, content 1280px, Egyptian Arabic, right-to-left.

1. Header in one row: logo "صغنن" on the right, then "مواليد", "بنات", "ولاد", "مناسبات", "تخفيضات", a wide search field, then icons for account, heart and cart with badge 2, and "English" on the far left. All menus are closed.
2. First view: a full-width banner, 620px tall: a cheerful 3D winter world in sky blue with snowy hills. Left: three friendly 3D cartoon children (like a modern animated film), from shortest to tallest, beside a giant yellow wooden growth ruler. Right: large playful sticker letters "شتا دافي لصغننك", white and yellow with a thick dark teal outline, a small stitched label "من يوم لـ 7 سنين", a coral-orange button "شوفي لبس الشتا". The bottom edge is a white snow wave. The words are real text, not part of the picture
3. "طوله قد إيه؟": the growth ruler across the full width from 50 to 122 cm, starting on the right. Five colored blocks rise like stairs, each with a child of that age standing on it.
4. Six category tiles in one row.
5. "وصل جديد": four product cards in one row. Under the mouse, one card shows its second photo and a row of size buttons "ضيفي بسرعة".
6. "لكل مناسبة": one large card "هدايا السبوع" and two smaller ones, "لبس العيد" and "أول يوم حضانة".
7. "رأي الأمهات": three reviews with customer photos.
8. Three promises in one row. Footer on plum with light text: help, about us, policies, social icons, payment methods.
```

### 12b. Only the banner, if the page is already drawn

Computer:

```
On the desktop home page, replace ONLY the first banner (the yellow block with the photo). Change nothing else. Also close the "بنات" menu, so the banner starts right under the header.

New banner: full width edge to edge, 620px tall, a cheerful 3D winter world made for small children, like a scene from a picture book. Not a photo in a box.
Background: soft sky blue, light at the top and a little deeper at the bottom, with rounded snowy hills. The bottom edge of the banner is a soft white snow wave that flows into the white page.
Left 55%: three happy Egyptian children as friendly 3D cartoon characters (like a modern animated film), about 1, 3 and 6 years old, no frame, full body, standing on the snow from shortest to tallest. Knitted hats, puffer jackets and boots in mustard, coral and teal. Behind them stands a giant yellow wooden growth ruler with tick marks and numbers 50 to 122, taller than the tallest child. The top of the ruler and one hat rise a little above the banner's edge.
Right 45%: the title as big playful sticker lettering in two lines, slightly tilted: "شتا دافي" in white, and larger below it "لصغننك" in sunny yellow, both with a thick dark teal outline and a soft shadow. Rounded, chubby Arabic letters, correctly joined. Under it a small white label with a stitched dashed border, like a clothing tag, with a mitten icon: "من يوم لـ 7 سنين". Then a large coral-orange pill button with dark text: "شوفي لبس الشتا", arrow pointing left.
Around them, only a few details: two puffy 3D clouds, some snowflakes, a small knitted ball of yarn whose thread curls behind the title.
The words are real text on top of the picture, never part of the picture. Keep empty sky behind the title so it is easy to read. Soft shadows and light gradients are allowed in this banner only; the rest of the page stays flat and white.
```

Phone:

```
On this mobile home page, replace ONLY the first banner. Change nothing else. Use the same winter world and the same 3D cartoon children as the banner on the desktop home page, but composed again for a phone, not made smaller.

Full width edge to edge, 520px tall. Soft sky blue with snowy hills.
Upper part: the title as sticker letters in two lines, centered, very large: "شتا دافي" in white and "لصغننك" in sunny yellow, with a thick, smooth, rounded dark teal outline without spikes. Under it the small white stitched label "من يوم لـ 7 سنين".
Middle: two of the children, the small one in the mustard jacket and the tall one in the teal jacket, full body, standing on the snow on both sides of the giant yellow growth ruler. Their boots are fully visible.
Lower part: the bottom edge is a white snow wave. The coral-orange pill button with dark text, "شوفي لبس الشتا", sits on the snow under the children, full width with 16px margins, and covers nobody.
One cloud and a few snowflakes only. The words are real text on top of the picture, never part of the picture.
```

Corrections after the first drawing (computer):

```
On the desktop home banner, make these small corrections only. Keep the children, the colors and the layout.
1. Move the children up so their boots stand on the snow, fully visible. Nothing may show below the white wave.
2. Make the title about 60% larger, so it fills the empty sky beside the children. Its dark teal outline is smooth and rounded, without spikes.
3. The ruler's numbers go up evenly by ten: 50, 60, 70, 80, 90, 100, 110, 120.
```

The banner changes with the season; the recipe stays: **one world, cut-out children, the ruler, sticker letters, one button.** Ideas: Eid (lanterns and balloons), summer (beach and sand), nursery (a yellow school bus), sebou' (moon and stars).

### 13. Product list

```
Same shop, same style, DESKTOP 1440px, Egyptian Arabic, right-to-left. Product list "بيجامات", "36 منتج".
Right side: a 260px filter column, always visible: "المقاس" first as a grid of buttons, then "لـ مين؟", "اللون", "السعر", "الموسم", "الموجود بس". Above the products: the chosen filters as removable pills, and "الترتيب: الأحدث" on the left. Products: three rows of four cards. The second row has one double-width photo card: "طقم كامل بـ 640 جنيه". Under the mouse, a card shows its second photo and size buttons. Button at the end: "شوفي كمان", with "24 من 36".
```

### 14. Product page

```
Same shop, same style, DESKTOP 1440px, Egyptian Arabic, right-to-left. Product "بيجامة قطن دبدوب".
Everything needed to buy is visible without scrolling on a 1440x900 screen.
Right side, a compact photo gallery, 640px wide: ONE main photo, 540px wide, 4:5, 16px corners, with round previous and next arrows and a small label "كبّري الصورة". On its right a vertical column of six small photos, 84px wide, 4:5, the first outlined in teal. The column is as tall as the main photo. Never show two large photos at once.
Left side, 540px, as tall as the gallery: name, stars "4.6" and "23 تقييم", price "270 جنيه" in coral with "300" crossed out, colors as small photos 48px wide, the growth ruler with the five size buttons and the sky blue flag "مقاس ياسين", the mint line "أغلب الأمهات قالوا: المقاس مظبوط", a teal button "ضيفي للسلة" with a heart button beside it. Under it delivery, cash and exchange as three small columns in one row, each an icon and two short lines.
Below, full width: "كمّلي الطقم" with three products and one total. Then description and fabric in two columns. Then "رأي الأمهات" with the fit bar, customer photos and three reviews.
```

### 14b. Smaller photos, if the page is already drawn

```
On this desktop product page, change ONLY the top section with the photos and the product details. Keep everything below it, and all colors, fonts and texts.

The photos are far too big. Make everything needed to buy visible without scrolling on a 1440x900 screen.

Right side: a compact photo gallery, 640px wide in total.
- ONE main photo, 540px wide, 4:5, 16px corners. On it: round white previous and next arrows, and a small white label "كبّري الصورة" with a zoom icon in the bottom corner.
- On the right of the main photo, a vertical column of the six small photos, 84px wide, 4:5, 10px apart. The first has a teal outline. The column is as tall as the main photo.
- Never show two large photos at once. Remove the photo grid.

Left side: the product details, about 540px wide, starting and ending at the same height as the gallery. Same order as now, with less space between the parts. The color photos are 48px wide. Under "ضيفي للسلة", show delivery, cash and exchange as three small columns in one row, each with an icon and two short lines, instead of a tall list.
```

### 15. Cart panel and checkout

```
Same shop, same style, DESKTOP 1440px, Egyptian Arabic, right-to-left. Draw 2 screens.

SCREEN A: the product page dimmed, and a 440px cart panel sliding in from the left: "اتضاف للسلة", three items, the free delivery progress line, total "810 جنيه", buttons "كمّلي الطلب" and "شوفي السلة".

SCREEN B: checkout with only the logo in the header. Right column, 60%: "هنوصّل فين؟" with the address fields in two columns, then "هتدفعي إزاي؟" with three choice cards. Left column, 40%, staying in place: "طلبك" with three items, 810, 50, "الإجمالي 860 جنيه", and the teal button "أكّدي الطلب". Do not draw card number fields.
```

### 16. English

```
Take the mobile home page and the mobile product page. Make an English, left-to-right version of both. Same style, same order, mirrored. Prices as "EGP 270". Logo "Soghanan". Titles: "How tall are they?", "Just in", "For every occasion", "Add to bag".
```

### 17. Yellow becomes sky blue, if screens are already drawn

```
Change the highlight color of the whole project, on every screen. Change only colors: no layout, text or photo changes.
- Every yellow area, card, flag and background becomes sky blue #BFE3F7, always with dark plum text #2A2438.
- Yellow #FFC94A stays only on the growth ruler and the banner's title letters.
- Main buttons and links stay teal #0F766E. Sale prices stay coral #C93B4A. The page stays white.
- The age 3-6 months changes from light blue to rose #FBE1EA, so it isn't confused with the brand's blue.
```

If Stitch changes only one screen, select each of the others and paste it again.

---

## Before we say yes

- [ ] In 3 seconds, does the first screen say "children's clothes" and look like no other shop?
- [ ] Can you do everything with the thumb of one hand?
- [ ] Is it clear which size to choose, without opening anything?
- [ ] Are price, delivery and cash visible before "ضيفي للسلة"?
- [ ] Is the Arabic Egyptian, and is the page really mirrored?
- [ ] Is every text easy to read, also on the sky blue and the soft colors?

Save each approved picture in [screens](./screens) (`S1-home.png`, `S4-product.png`, ...). Then [DESIGN.md](./DESIGN.md) gets the new rules: white instead of cream, sky blue instead of yellow, the age colors and the growth ruler.

## What the backend and the dashboard need

Already there: categories, search with suggestions, filter by price, cart without login, coupons, favourites, reviews, addresses, cash and card, orders and cancelling.

| New on the website | Backend | Dashboard | Size |
|---|---|---|---|
| Arabic and English product names | Two names, two descriptions, a migration | Two fields | Medium |
| Filter by size, color, girl/boy, season | Proper fields, new indexes, counts | Choose from lists instead of typing | Large |
| Photos for each color | Link photos to a color | Choose the color of each photo | Medium |
| Sizes in centimeters, "which size?" | Size charts and the calculation | A page for size charts | Medium |
| "عيالي": child, height, reminders | New collection, private data | Nothing | Medium |
| Buying without an account | Orders with a phone number and no user | Show "guest" | Large |
| Delivery price and days by governorate | A price table (now one price for all) | A page to edit it | Small |
| Reviews with fit, child's height and photos | New fields, photo check | Show them | Medium |
| "كمّلي الطقم" | Link products to each other | Choose them | Small |
| Change the size, or return | Requests with their own states | A page to answer them | Large |
| "قوليلي لما يرجع" | A waiting list and a message | A count per size | Small |
| Gift wrap and card | Fields and a price on the order | Show it on the order | Small |
| Home page banners and occasions | Banners (a picture without words for the computer and one for the phone, the texts, dates) and collections | A page to edit them | Medium |
| Login with mobile or Google | SMS codes cost money for each message; Google is free | Nothing | Medium |
| Mobile wallet | First ask our payment company | Show it | Small |

Decisions only the shop's owner can make:

- **Exchange rules.** "14 يوم" is an example. Check Egyptian consumer law and write your own policy.
- **WhatsApp.** Which number, and who answers?
- **Real size charts** from your supplier. The centimeters above are usual values, not yours.
- **Children's data.** We keep a first name, birthday and height only, no photos, and a mother can delete them.
