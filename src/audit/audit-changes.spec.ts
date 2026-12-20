import { Schema, Types, model } from 'mongoose';
import { changesBetween, withoutSecrets } from './audit-changes';

describe('audit changes', () => {
  it('lists only what really changed, as { from, to }', () => {
    expect(
      changesBetween(
        { name: 'Mug', price: 100, brand: 'Acme' },
        { name: 'Big Mug', price: 100, brand: undefined },
      ),
    ).toEqual({ name: { from: 'Mug', to: 'Big Mug' } });
  });

  it('compares ids, dates and maps by content', () => {
    const id = new Types.ObjectId();
    const at = new Date('2026-01-01T00:00:00Z');
    expect(
      changesBetween(
        { category: id, endsAt: at, options: new Map([['size', 'L']]) },
        { category: String(id), endsAt: new Date(at), options: { size: 'L' } },
      ),
    ).toEqual({});
  });

  it('never writes a secret, only "changed"', () => {
    expect(
      changesBetween({ password: '$2b$10$hash' }, { password: 'new one' }),
    ).toEqual({
      password: 'changed',
    });
    expect(
      withoutSecrets({
        user: { email: 'a@b.c', refreshToken: 'abc' },
        list: [{ token: 'x' }],
      }),
    ).toEqual({
      user: { email: 'a@b.c', refreshToken: 'changed' },
      list: [{ token: 'changed' }],
    });
  });

  it('a field going from a value to nothing is a change (null)', () => {
    expect(
      changesBetween({ discountType: 'percent' }, { discountType: null }),
    ).toEqual({
      discountType: { from: 'percent', to: null },
    });
  });

  it('reads Mongoose documents and sub-documents as plain data (no endless walk)', () => {
    const Thing = model(
      'AuditChangesSpecThing',
      new Schema({
        image: new Schema({ url: String, width: Number }, { _id: false }),
      }),
    );
    const before = new Thing({ image: { url: 'a.webp', width: 100 } });
    expect(changesBetween(before, { image: null })).toEqual({
      image: { from: { url: 'a.webp', width: 100 }, to: null },
    });
    expect(withoutSecrets({ doc: before })).toMatchObject({
      doc: { image: { url: 'a.webp', width: 100 } },
    });
  });
});
