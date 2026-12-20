import { HttpException, type ArgumentMetadata } from '@nestjs/common';
import { RejectOperatorsPipe } from './reject-operators.pipe';

const body: ArgumentMetadata = { type: 'body' };
const pipe = new RejectOperatorsPipe();
const refused = (value: unknown, meta = body) => {
  try {
    pipe.transform(value, meta);
    return null;
  } catch (e) {
    return (e as HttpException).getResponse();
  }
};

/** Phase 8, Step 5: the second guard against NoSQL injection. */
describe('RejectOperatorsPipe', () => {
  it('lets normal bodies through unchanged (a "$" in a VALUE is fine)', () => {
    const value = { name: 'Cost $5', tags: ['a', '$b'], nested: { ok: 1 } };
    expect(pipe.transform(value, body)).toBe(value);
    expect(refused('plain text')).toBeNull();
    expect(refused(null)).toBeNull();
  });

  it('refuses a key starting with "$", at any depth, and says where', () => {
    expect(refused({ email: { $ne: null } })).toMatchObject({
      code: 'OPERATOR_NOT_ALLOWED',
      details: { path: 'email.$ne' },
    });
    expect(refused({ a: [{ b: { $where: 'x' } }] })).toMatchObject({
      details: { path: 'a.0.b.$where' },
    });
  });

  it('checks query strings too, but not route params or custom args', () => {
    expect(refused({ $where: 'x' }, { type: 'query' })).not.toBeNull();
    expect(refused({ $where: 'x' }, { type: 'param' })).toBeNull();
    expect(refused({ $where: 'x' }, { type: 'custom' })).toBeNull();
  });

  it('refuses absurdly deep bodies instead of walking them forever', () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 100; i++) {
      deep = { next: deep };
    }
    expect(refused(deep)).toMatchObject({ code: 'BODY_TOO_DEEP' });
  });
});
