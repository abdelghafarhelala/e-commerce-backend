import { FakeFileStorage } from './fake-file-storage';
import { fileStorageContract } from './file-storage.contract-spec';

describe('FakeFileStorage (in memory)', () => {
  const storage = new FakeFileStorage();
  fileStorageContract(() => storage);

  it('can pretend the storage is down', async () => {
    storage.failNext(1);
    await expect(storage.head('anything')).rejects.toThrow('storage is down');
    await expect(storage.head('anything')).resolves.toBeNull();
  });
});
