import { getConnectionToken } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { OutboxService } from '../src/outbox/outbox.service';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Phase 4, Step 8: the transactional outbox. "Send the email" is written as
 * a ROW, in the SAME transaction as the change it belongs to.
 */
describe('Outbox (e2e)', () => {
  let t: TestContext;
  let outbox: OutboxService;
  let connection: Connection;

  beforeAll(async () => {
    t = await createTestApp();
    outbox = t.app.get(OutboxService);
    connection = t.app.get(getConnectionToken());
    await t.getModel('OutboxMessage').syncIndexes();
  });
  beforeEach(() => t.resetDb());
  afterAll(() => t.close());

  const rows = () => t.getModel<any>('OutboxMessage').find().lean();

  it('commits with the transaction', async () => {
    await connection.transaction((session) =>
      outbox.add('order.paid', { orderNumber: 'ORD-1' }, session),
    );
    const [row] = await rows();
    expect(row).toMatchObject({
      type: 'order.paid',
      payload: { orderNumber: 'ORD-1' },
      status: 'pending',
      attempts: 0,
    });
  });

  it('disappears when the transaction rolls back (no email for a change that never happened)', async () => {
    await expect(
      connection.transaction(async (session) => {
        await outbox.add('order.paid', { orderNumber: 'ORD-1' }, session);
        throw new Error('something later in the transaction failed');
      }),
    ).rejects.toThrow('something later');
    expect(await rows()).toHaveLength(0);
  });

  it('a dedupe key allows the same message only once', async () => {
    const add = () =>
      connection.transaction((session) =>
        outbox.add(
          'order.paid',
          { orderNumber: 'ORD-1' },
          session,
          'order.paid:ORD-1',
        ),
      );
    await add();
    await expect(add()).rejects.toMatchObject({ code: 11000 });
    expect(await rows()).toHaveLength(1);
  });
});
