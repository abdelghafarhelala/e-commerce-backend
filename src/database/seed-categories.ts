type Names = [name: string, nameAr: string];

/** The sample shop: who it is for (or what kind), then what it is. */
export const SEED_CATEGORIES: { main: Names; inside: Names[] }[] = [
  {
    main: ['Baby', 'بيبي'],
    inside: [
      ['Sleepsuits', 'سلوبيت'],
      ['Pajamas', 'بيجامات'],
      ['Outfits', 'أطقم خروج'],
    ],
  },
  {
    main: ['Girls', 'بناتي'],
    inside: [
      ['Dresses', 'فساتين'],
      ['Sets', 'أطقم'],
      ['Pajamas', 'بيجامات'],
    ],
  },
  {
    main: ['Boys', 'ولادي'],
    inside: [
      ['Sets', 'أطقم'],
      ['T-shirts & Shirts', 'تيشيرتات وقمصان'],
      ['Pants & Shorts', 'بناطيل وشورتات'],
    ],
  },
  {
    main: ['Shoes', 'أحذية'],
    inside: [
      ['Sneakers', 'كوتشيهات'],
      ['Dress Shoes', 'أحذية خروج'],
      ['Sandals', 'صنادل'],
    ],
  },
  {
    main: ['Underwear', 'ملابس داخلية'],
    inside: [
      ['Underwear Sets', 'أطقم داخلية'],
      ['Socks', 'شرابات'],
      ['Tights', 'كولونات'],
    ],
  },
  {
    main: ['Baby Essentials', 'مستلزمات البيبي'],
    inside: [
      ['Feeding', 'الرضاعة والأكل'],
      ['Blankets & Swaddles', 'بطاطين ولفة'],
      ['Bath', 'الاستحمام'],
    ],
  },
  {
    main: ['Accessories', 'إكسسوارات'],
    inside: [
      ['Hats & Caps', 'طواقي وكابات'],
      ['Bags', 'شنط'],
      ['Hair Accessories', 'توك وبندانات'],
    ],
  },
  {
    main: ['Toys', 'ألعاب'],
    inside: [
      ['Learning Toys', 'ألعاب تعليمية'],
      ['Baby Toys', 'ألعاب بيبي'],
      ['Outdoor Toys', 'ألعاب خارجية'],
    ],
  },
];
