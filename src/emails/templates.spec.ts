import { renderEmail } from './templates';

const order = { name: 'منى', orderNumber: 'ORD-2026-000001', total: 86000 };

describe("customers' emails", () => {
  it('Arabic, right to left, with the money as the website writes it', () => {
    const { subject, text, html } = renderEmail('order-confirmed', order);
    expect(subject).toContain('طلبك وصلنا');
    expect(text).toContain('860 جنيه');
    expect(html).toContain('dir="rtl" lang="ar"');
  });

  it('without an address there is no button', () => {
    const { html } = renderEmail('order-confirmed', order);
    expect(html).not.toContain('<a ');
  });

  it("a guest's link opens her order: it says to keep it", () => {
    const url = 'https://shop.test/order#k=secret';
    const { text, html } = renderEmail('order-paid', { ...order, url });
    expect(html).toContain(`href="${url}"`);
    expect(text).toContain(url);
    expect(text).toContain('ماتبعتيهوش لحد');
    const own = renderEmail('order-paid', {
      ...order,
      url: 'https://shop.test/order?order=ORD-2026-000001',
    });
    expect(own.text).not.toContain('ماتبعتيهوش لحد');
  });

  it('on its way: how much cash, or that nothing is left to pay', () => {
    const text = (isCash: boolean) =>
      renderEmail('order-shipped', { ...order, isCash }).text;
    expect(text(true)).toContain('جهّزي 860 جنيه كاش');
    expect(text(false)).toContain('الطلب مدفوع');
  });

  it('what somebody typed as a name or got as a link is only text', () => {
    const { html } = renderEmail('password-reset', {
      name: '<script>alert(1)</script>',
      resetUrl: 'https://shop.test/?a="><img src=x>',
    });
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
  });
});
