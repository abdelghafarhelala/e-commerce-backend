/**
 * Emails as plain functions: params in, { subject, text, html } out.
 * Always a text version too (some clients show only that), and EVERY value
 * from users (names, addresses) is HTML-escaped: an email is a web page.
 *
 * Customers read Egyptian Arabic, spoken to a mother, like the website.
 * The staff's emails are in English, like the dashboard.
 */
import type { NewOrderNews } from '../staff-news/staff-notifier';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const escapeHtml = (value: unknown) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const amount = (minor: number, minimumFractionDigits: number) =>
  (minor / 100).toLocaleString('en-US', {
    minimumFractionDigits,
    maximumFractionDigits: 2,
  });

/** 123450 piasters -> "1,234.50 EGP" */
export const formatMoney = (minor: number, currency = 'EGP') =>
  `${amount(minor, 2)} ${currency}`;

/** 123450 -> "1,234.50 جنيه", and 86000 -> "860 جنيه", like the website. */
const pounds = (minor: number) =>
  `${amount(minor, minor % 100 === 0 ? 0 : 2)} جنيه`;

/** "الثلاثاء 15 ديسمبر، 12:30 م": her time, whatever the server's is. */
const cairoTime = (iso: string) =>
  new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Africa/Cairo',
  }).format(new Date(iso));

/**
 * "ORD-2026-000001" in the middle of Arabic: these two invisible signs keep
 * its parts in their order (Unicode: "first strong isolate").
 */
const isolate = (value: string) => `\u2068${value}\u2069`;

/** Paragraphs -> text + escaped html. */
function email(subject: string, paragraphs: string[]): RenderedEmail {
  return {
    subject,
    text: paragraphs.join('\n\n'),
    html: paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n'),
  };
}

/** "north_sinai" -> "North Sinai" */
const placeName = (governorate: string) =>
  governorate
    .split(/[_-]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

interface Button {
  label: string;
  url: string;
}

/**
 * An email to a customer. Its style is written on each element: many email
 * programs throw a <style> away. The address stands under the button as
 * well, for programs that don't show buttons.
 */
function letter(
  subject: string,
  /** null: we only know her address. */
  name: string | null,
  paragraphs: string[],
  button?: Button | null,
  /** Under the button. */
  end: string[] = [],
): RenderedEmail {
  const hello = name ? `أهلاً ${isolate(name)}،` : 'أهلاً بيكي،';
  const p = (text: string) =>
    `<p style="margin:0 0 16px">${escapeHtml(text)}</p>`;
  const link = button && escapeHtml(button.url);
  return {
    subject,
    text: [
      hello,
      ...paragraphs,
      ...(button ? [`${button.label}:\n${button.url}`] : []),
      ...end,
    ].join('\n\n'),
    html: [
      '<div dir="rtl" lang="ar" style="max-width:560px;margin:0 auto;padding:24px;text-align:right;font-family:Tahoma,Arial,sans-serif;font-size:16px;line-height:1.7;color:#2a2438">',
      ...[hello, ...paragraphs].map(p),
      ...(button
        ? [
            `<p style="margin:24px 0"><a href="${link}" style="display:inline-block;padding:12px 28px;border-radius:999px;background:#0f766e;color:#ffffff;text-decoration:none;font-weight:bold">${escapeHtml(button.label)}</a></p>`,
            `<p style="margin:0 0 16px;font-size:13px;color:#6b6578">لو الزرار مش شغّال، افتحي اللينك ده:<br><a href="${link}" dir="ltr" style="color:#0f766e;word-break:break-all">${link}</a></p>`,
          ]
        : []),
      ...end.map(p),
      '</div>',
    ].join('\n'),
  };
}

interface OrderParams {
  name: string;
  orderNumber: string;
  total: number;
  /**
   * Her order on the website. Filled in just before sending (order-links.ts),
   * never in a queue job: a guest's has the key to her order in it.
   */
  url?: string | null;
}
const seeOrder = ({ url }: Pick<OrderParams, 'url'>): Button | null =>
  url ? { label: 'شوفي طلبك', url } : null;
/** A guest's link is a key. */
const keepIt = ({ url }: Pick<OrderParams, 'url'>) =>
  url?.includes('#k=') ? ['اللينك ده بيفتح طلبك إنتي، فماتبعتيهوش لحد.'] : [];

interface ReturnParams extends Omit<OrderParams, 'total'> {
  /** What it is called in Arabic. */
  item: string;
  isExchange: boolean;
}

export const templates = {
  'order-confirmed': (p: OrderParams) =>
    letter(
      `طلبك وصلنا: ${isolate(p.orderNumber)}`,
      p.name,
      [
        `طلبك رقم ${isolate(p.orderNumber)} وصلنا. الإجمالي ${pounds(p.total)}، تدفعيه كاش لما تستلمي.`,
        'هنكلّمك على الموبايل نأكّد معاكي، وهنبعتلك إيميل لما الطلب يخرج للتوصيل.',
      ],
      seeOrder(p),
      keepIt(p),
    ),
  'order-voucher': (p: OrderParams & { reference: string; payBy: string }) =>
    letter(
      `رقم فوري لطلبك ${isolate(p.orderNumber)}`,
      p.name,
      [
        `ادفعي ${pounds(p.total)} بالرقم ده في أي مكان فيه فوري، أو من تطبيق فوري: ${isolate(p.reference)}`,
        `حاجتك محجوزة ليكي لحد ${cairoTime(p.payBy)}. بعد كده الطلب بيتلغى لوحده.`,
        'أول ما تدفعي هنبعتلك إيميل، ونبدأ نجهّز طلبك.',
      ],
      seeOrder(p),
      keepIt(p),
    ),
  'order-paid': (p: OrderParams) =>
    letter(
      `الدفع تم: ${isolate(p.orderNumber)}`,
      p.name,
      [
        `استلمنا ${pounds(p.total)} لطلبك رقم ${isolate(p.orderNumber)}. شكراً ليكي.`,
        'هنجهّزه، وهنبعتلك إيميل لما يخرج للتوصيل.',
      ],
      seeOrder(p),
      keepIt(p),
    ),
  'order-shipped': (p: OrderParams & { isCash: boolean }) =>
    letter(
      `طلبك في الطريق: ${isolate(p.orderNumber)}`,
      p.name,
      [
        `طلبك رقم ${isolate(p.orderNumber)} خرج مع المندوب.`,
        p.isCash
          ? `جهّزي ${pounds(p.total)} كاش، وخلّي موبايلك جنبك، ممكن يكلّمك.`
          : 'الطلب مدفوع، ومش هتدفعي حاجة للمندوب. خلّي موبايلك جنبك، ممكن يكلّمك.',
      ],
      seeOrder(p),
      keepIt(p),
    ),
  'order-refunded': (p: OrderParams & { isCard: boolean }) =>
    letter(
      `فلوسك رجعت: ${isolate(p.orderNumber)}`,
      p.name,
      [
        `رجّعنا ${pounds(p.total)} بتاعة الطلب رقم ${isolate(p.orderNumber)}${p.isCard ? ' على الكارت' : ''}.`,
        ...(p.isCard
          ? ['البنك ممكن ياخد من 5 لـ 10 أيام شغل لحد ما تظهر في حسابك.']
          : []),
      ],
      seeOrder(p),
      keepIt(p),
    ),
  'late-payment-refunded': (p: OrderParams & { isCard: boolean }) =>
    letter(
      `هنرجّعلك فلوس الطلب ${isolate(p.orderNumber)}`,
      p.name,
      [
        `الدفع بتاع الطلب رقم ${isolate(p.orderNumber)} وصلنا بعد ما الطلب اتلغى، والحاجة مبقتش متاحة.`,
        `هنرجّعلك الـ ${pounds(p.total)} كلها${p.isCard ? ' على الكارت' : ''}. حقّك علينا!`,
      ],
      seeOrder(p),
      keepIt(p),
    ),
  'return-approved': (p: ReturnParams & { weShip: boolean }) =>
    letter(
      `وافقنا على طلب ${p.isExchange ? 'التبديل' : 'الترجيع'}`,
      p.name,
      [
        `وافقنا على ${p.isExchange ? 'تبديل' : 'ترجيع'} ${isolate(p.item)} من طلبك رقم ${isolate(p.orderNumber)}.`,
        'هنكلّمك على الموبايل نتفق على ميعاد المندوب. سيبي الحاجة زي ما هي، بالتيكت بتاعها.',
        p.weShip
          ? 'مصاريف الشحن علينا.'
          : 'مصاريف الشحن عليكي، وهنقولك المبلغ وإحنا بنكلّمك.',
      ],
      seeOrder(p),
      keepIt(p),
    ),
  'return-rejected': (p: ReturnParams & { answer: string }) =>
    letter(
      `بخصوص طلب ${p.isExchange ? 'التبديل' : 'الترجيع'}`,
      p.name,
      [
        `للأسف مش هنقدر ${p.isExchange ? 'نبدّل' : 'نرجّع'} ${isolate(p.item)} من طلبك رقم ${isolate(p.orderNumber)}.`,
        `السبب: ${isolate(p.answer)}`,
      ],
      seeOrder(p),
      keepIt(p),
    ),
  'return-refunded': (p: ReturnParams & { amount: number; isCard: boolean }) =>
    letter(
      `فلوسك رجعت: ${isolate(p.orderNumber)}`,
      p.name,
      [
        `رجّعنالك ${pounds(p.amount)} بتاعة ${isolate(p.item)} من طلبك رقم ${isolate(p.orderNumber)}.`,
        ...(p.isCard
          ? [
              'المبلغ راجع على الكارت، والبنك ممكن ياخد من 5 لـ 10 أيام شغل لحد ما يظهر في حسابك.',
            ]
          : []),
      ],
      seeOrder(p),
      keepIt(p),
    ),
  'back-in-stock': (p: { item: string; picked: string; url: string }) =>
    letter(
      `رجع تاني: ${isolate(p.item)}`,
      null,
      [
        `${isolate(p.item)}${p.picked ? ` (${isolate(p.picked)})` : ''} رجع تاني عندنا.`,
        'مش بنحجزه، فلو لسه عايزاه اطلبيه قبل ما يخلص.',
      ],
      { label: 'شوفيه', url: p.url },
      ['طلبتي مننا نقولك لما يرجع، ومش هنبعتلك عنه تاني.'],
    ),
  'password-reset': (p: { name: string; resetUrl: string }) =>
    letter(
      'كلمة سر جديدة لحسابك',
      p.name,
      [
        'حد طلب يغيّر كلمة السر بتاعة حسابك. لو إنتي، دوسي على الزرار ده خلال 30 دقيقة.',
      ],
      { label: 'اختاري كلمة سر جديدة', url: p.resetUrl },
      ['لو مش إنتي، سيبي الإيميل ده: كلمة السر بتاعتك زي ما هي.'],
    ),
  'verify-email': (p: { name: string; verifyUrl: string }) =>
    letter(
      'أكّدي إيميلك',
      p.name,
      ['دوسي على الزرار ده خلال 24 ساعة، عشان نتأكد إن الإيميل ده بتاعك.'],
      { label: 'أكّدي الإيميل', url: p.verifyUrl },
      ['لو ماعملتيش حساب عندنا، سيبي الإيميل ده.'],
    ),
  'password-changed': (p: { name: string }) =>
    letter('كلمة السر بتاعتك اتغيّرت', p.name, [
      'كلمة السر بتاعة حسابك اتغيّرت دلوقتي، وخرّجنا حسابك من كل الأجهزة.',
      'لو مش إنتي اللي غيّرتيها، ادخلي على الموقع ودوسي "نسيتي كلمة السر؟" حالاً.',
    ]),

  // ------------------------------------------------------------- the staff's
  'refund-needed': (p: { orderNumber: string; total: number }) =>
    email(`Refund needed: ${p.orderNumber}`, [
      `The customer cancelled order ${p.orderNumber}, which was already paid by card (${formatMoney(p.total)}).`,
      'Open the order in the dashboard and press "Refund" to send the money back.',
    ]),
  // The subject alone says enough on a locked phone.
  'new-order': (p: NewOrderNews) =>
    email(
      `New order: ${formatMoney(p.total)}, ${placeName(p.governorate)} (${p.orderNumber})`,
      [
        `${p.orderNumber}: ${formatMoney(p.total)}, ${p.isCash ? 'cash on delivery' : 'already paid'}, to ${placeName(p.governorate)}.`,
        ...p.items.map(({ name, quantity }) => `${quantity} x ${name}`),
        p.link
          ? `Call the customer and confirm it: ${p.link}`
          : 'Open "Orders" in the dashboard, call the customer and confirm it.',
      ],
    ),
  'return-requested': (p: {
    returnNumber: string;
    orderNumber: string;
    item: string;
    isExchange: boolean;
  }) =>
    email(
      `${p.isExchange ? 'Exchange' : 'Return'} asked for: ${p.orderNumber}`,
      [
        `The customer of order ${p.orderNumber} asks to ${p.isExchange ? 'exchange' : 'return'} ${p.item} (${p.returnNumber}).`,
        'Open "Returns" in the dashboard to approve or refuse it.',
      ],
    ),
  'low-stock': (p: {
    name: string;
    sku: string;
    stock: number;
    threshold: number;
  }) =>
    email(`Low stock: ${p.name} (${p.stock} left)`, [
      `${p.name} (SKU ${p.sku}) is down to ${p.stock}, at or below its alert level of ${p.threshold}.`,
      'Restock it from the admin dashboard before it sells out.',
    ]),
  'daily-report': (p: {
    date: string;
    orders: number;
    revenue: number;
    averageOrderValue: number;
    topProducts: { name: string; quantity: number; revenue: number }[];
  }) =>
    email(
      `Sales ${p.date}: ${p.orders} order${p.orders === 1 ? '' : 's'}, ${formatMoney(p.revenue)}`,
      [
        `Orders: ${p.orders}. Revenue: ${formatMoney(p.revenue)}. Average order: ${formatMoney(p.averageOrderValue)}.`,
        p.topProducts.length
          ? `Top products: ${p.topProducts
              .map(
                (t) => `${t.name} x${t.quantity} (${formatMoney(t.revenue)})`,
              )
              .join(', ')}.`
          : 'No sales.',
      ],
    ),
} as const;

export type EmailTemplate = keyof typeof templates;
export type EmailParams<T extends EmailTemplate> = Parameters<
  (typeof templates)[T]
>[0];

export function renderEmail<T extends EmailTemplate>(
  template: T,
  params: EmailParams<T>,
): RenderedEmail {
  const render = templates[template] as (p: EmailParams<T>) => RenderedEmail;
  if (!render) {
    throw new Error(`unknown email template "${template}"`);
  }
  return render(params);
}
