import type { Attribute } from '../../src/attributes/schemas/attribute.schema';
import { STARTER_LISTS } from '../../src/attributes/starter-lists';
import type { TestContext } from './test-app';

/** The size and color lists, as the migration and the seed make them. */
export async function useStarterLists(
  t: TestContext,
): Promise<{ size: string; color: string }> {
  const attributes = t.getModel<Attribute>('Attribute');
  const size = await attributes.create(STARTER_LISTS.size);
  const color = await attributes.create(STARTER_LISTS.color);
  return { size: String(size._id), color: String(color._id) };
}
