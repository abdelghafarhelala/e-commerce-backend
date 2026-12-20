/**
 * Emails as plain functions: params in, { subject, text, html } out.
 * Always a text version too (some clients show only that), and EVERY value
 * from users (names, addresses) is HTML-escaped: an email is a web page.
 */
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

/** 123450 piasters -> "1,234.50 EGP" */
export const formatMoney = (minor: number, currency = 'EGP') =>
  `${(minor / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${currency}`;

/** Paragraphs -> text + escaped html. */
function email(subject: string, paragraphs: string[]): RenderedEmail {
  return {
    subject,
    text: paragraphs.join('\n\n'),
    html: paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n'),
  };
}

interface OrderParams {
  name: string;
  orderNumber: string;
  total: number;
}

export const templates = {
  'order-confirmed': (p: OrderParams) =>
    email(`Order ${p.orderNumber} confirmed`, [
      `Hi ${p.name},`,
      `We received your order ${p.orderNumber} (${formatMoney(p.total)}). You'll pay cash on delivery.`,
      'We will let you know when it ships.',
    ]),
  'order-paid': (p: OrderParams) =>
    email(`Payment received for ${p.orderNumber}`, [
      `Hi ${p.name},`,
      `We received your payment of ${formatMoney(p.total)} for order ${p.orderNumber}.`,
      'We are preparing it now.',
    ]),
  'order-refunded': (p: OrderParams) =>
    email(`Refund for ${p.orderNumber}`, [
      `Hi ${p.name},`,
      `Your refund of ${formatMoney(p.total)} for order ${p.orderNumber} is done. Banks usually show it within 5-10 working days.`,
    ]),
  'late-payment-refunded': (p: OrderParams) =>
    email(`Your payment for ${p.orderNumber} was refunded`, [
      `Hi ${p.name},`,
      `Your payment for order ${p.orderNumber} arrived after the order had expired, and the items were no longer available.`,
      `We refunded the full ${formatMoney(p.total)}. Sorry about that!`,
    ]),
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
  'password-reset': (p: { name: string; resetUrl: string }) =>
    email('Reset your password', [
      `Hi ${p.name},`,
      `Someone (hopefully you) asked to reset your password. Open this link within 30 minutes: ${p.resetUrl}`,
      "If it wasn't you, ignore this email: your password stays the same.",
    ]),
  'verify-email': (p: { name: string; verifyUrl: string }) =>
    email('Confirm your email', [
      `Hi ${p.name},`,
      `Please confirm this is your email address by opening this link within 24 hours: ${p.verifyUrl}`,
      "If you didn't create an account, ignore this email.",
    ]),
  'password-changed': (p: { name: string }) =>
    email('Your password was changed', [
      `Hi ${p.name},`,
      'Your password was just changed and every device was logged out.',
      "If this wasn't you, reset your password now and contact us.",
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
