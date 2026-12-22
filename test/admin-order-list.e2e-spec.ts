import { Types } from 'mongoose';
import { createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

/** The dashboard's order list: search, filters, sorting and totals. */
describe('Admin order list (e2e)', () => {
  let t: TestContext;
  let admin: Record<string, string>;
  let count = 0;

  const save = (changes: Record<string, unknown> = {}) => {
    count += 1;
    const { fullName, phone, governorate, ...order } = {
      fullName: 'Sara Ali',
      phone: '01099999999',
      governorate: 'cairo',
      ...changes,
    } as Record<string, unknown>;
    return t.getModel('Order').create({
      orderNumber: `ORD-2026-${String(count).padStart(6, '0')}`,
      user: new Types.ObjectId(),
      items: [],
      subtotal: 10000,
      shippingFee: 0,
      total: 10000,
      paymentMethod: 'cod',
      status: 'pending',
      idempotencyKey: `key-${count}`,
      requestHash: 'x',
      shippingAddress: {
        fullName,
        phone,
        governorate,
        city: 'City',
        street: 'Street',
      },
      ...order,
    });
  };
  const get = (address: string) =>
    t.http().get(`/admin/orders${address}`).set(admin);
  /** The last digits of the order numbers, in the order of the list. */
  const found = async (query: Record<string, string>) => {
    const res = await get(`?${new URLSearchParams(query)}`).expect(200);
    return (res.body.data as { orderNumber: string }[]).map((order) =>
      Number(order.orderNumber.slice(-6)),
    );
  };

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
    admin = bearer(await t.loginAsAdmin());
    expect((await get('/totals').expect(200)).body.data).toEqual({
      total: 0,
      toConfirm: 0,
      inProgress: 0,
      sales: 0,
      highestTotal: 0,
    });

    const user = await t.getModel('User').create({
      name: 'Mona',
      email: 'mona.adel@example.com',
      password: 'not-a-real-hash',
      gender: 'female',
      phone: '01055555555',
    });
    await save({ fullName: 'أحمد فتحى', phone: '01012345678', total: 30000 }); // 1
    await save({ status: 'shipped', governorate: 'giza', total: 20000 }); // 2
    await save({
      status: 'awaiting_payment',
      paymentMethod: 'card',
      total: 90000,
    }); // 3
    await save({ status: 'cancelled', paymentStatus: 'refunded', total: 5000 }); // 4
    await save({ status: 'delivered', paymentStatus: 'paid', user: user._id }); // 5
    count = 11;
    await save({
      status: 'processing',
      fullName: 'فاطمة السيد',
      phone: '+201155554444',
    }); // 12
  });
  afterAll(() => t.close());

  it.each([
    [{}, [12, 5, 4, 3, 2, 1]],
    [{ paymentMethod: 'card' }, [3]],
    [{ paymentStatus: 'refunded' }, [4]],
    [{ governorate: 'giza' }, [2]],
    [{ minTotal: '20000', maxTotal: '30000' }, [2, 1]],
    [{ status: 'shipped', governorate: 'cairo' }, []],
    [{ sort: 'oldest' }, [1, 2, 3, 4, 5, 12]],
    [{ sort: 'total_desc', minTotal: '20000' }, [3, 1, 2]],
    [{ sort: 'total_asc', maxTotal: '20000' }, [4, 12, 5, 2]],
  ])('%j', async (query, numbers) => {
    expect(await found(query as Record<string, string>)).toEqual(numbers);
  });

  it.each([
    ['the whole number', 'ORD-2026-000002', [2]],
    ['a part of it, in small letters', 'ord-2026-00001', [12]],
    ['only its last digits', '12', [12]],
    ['a part of a phone', '0123456', [1]],
    ['a phone with +20 and spaces', '+20 101 234 5678', [1]],
    ['a phone saved with +20', '01155554444', [12]],
    ['the start of a name', 'sar', [5, 4, 3, 2]],
    ['another spelling', 'احمد', [1]],
    ['two words, in any order', 'فتحي احمد', [1]],
    ['another ending', 'فاطمه', [12]],
    ['the start of an email', 'Mona.adel@', [5]],
    ['the middle of a word finds nothing', 'ara', []],
    ['signs are only signs', '.*', []],
    ['nothing but signs', '%%%', []],
    ['only spaces: no search', '  ', [12, 5, 4, 3, 2, 1]],
  ])('search: %s', async (_name, search, numbers) => {
    expect(await found({ search })).toEqual(numbers);
  });

  it('search and filters work together', async () => {
    expect(await found({ search: 'sara', status: 'shipped' })).toEqual([2]);
  });

  it('the totals', async () => {
    const res = await get('/totals').expect(200);
    expect(res.body.data).toEqual({
      total: 6,
      toConfirm: 1,
      inProgress: 2,
      sales: 30000 + 20000 + 10000 + 10000,
      highestTotal: 90000,
    });
  });

  describe('the numbers on the status tabs', () => {
    const none = {
      awaiting_payment: 0,
      pending: 0,
      confirmed: 0,
      processing: 0,
      shipped: 0,
      delivered: 0,
      cancelled: 0,
      returned: 0,
    };
    const today = new Date(Date.now() - 3600_000).toISOString();
    it.each([
      [
        {},
        {
          awaiting_payment: 1,
          pending: 1,
          processing: 1,
          shipped: 1,
          delivered: 1,
          cancelled: 1,
        },
      ],
      // The chosen tab, page and sorting don't matter.
      [
        { status: 'pending', governorate: 'giza', page: '3', sort: 'oldest' },
        { shipped: 1 },
      ],
      [
        { minTotal: '20000', from: today },
        { pending: 1, shipped: 1, awaiting_payment: 1 },
      ],
      [{ search: 'mona.adel@' }, { delivered: 1 }],
      [{ email: 'nobody@example.com' }, {}],
      [{ to: today }, {}],
    ])('%j', async (query, some) => {
      const res = await get(
        `/status-counts?${new URLSearchParams(query as Record<string, string>)}`,
      ).expect(200);
      expect(res.body.data).toEqual({
        total: Object.values(some).reduce((sum, one) => sum + one, 0),
        byStatus: { ...none, ...some },
      });
    });
  });

  it.each([
    'sort=biggest',
    'paymentStatus=maybe',
    'governorate=paris',
    'minTotal=-1',
    'search=a&search=b',
  ])('refuses %s', async (query) => {
    await get(`?${query}`).expect(400);
  });
});
