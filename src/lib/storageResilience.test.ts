import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  StoragePersistenceError,
  clearVolatileMemory,
  createResilientStorage,
  getStorageHealth,
  markStorageHealthy,
  probePersistentStorage,
  reportStorageFailure,
  safeLocalStorageGetItem,
  safeLocalStorageSetItem,
  syncStorageHealth,
} from './storageResilience';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  clear() {
    this.values.clear();
  }
  getItem(key: string) {
    return this.values.has(key) ? this.values.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.values.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

describe('storageResilience', () => {
  beforeEach(() => {
    clearVolatileMemory();
    markStorageHealthy();
    vi.unstubAllGlobals();
  });

  it('marks volatile mode on quota errors', () => {
    const err = Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
    const wrapped = reportStorageFailure(err, 'write test');
    expect(wrapped).toBeInstanceOf(StoragePersistenceError);
    expect(wrapped.reason).toBe('quota');
    expect(getStorageHealth().volatile).toBe(true);
    expect(getStorageHealth().message).toMatch(/full/i);
  });

  it('marks volatile mode when localStorage is unavailable', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(() => safeLocalStorageSetItem('k', 'v')).toThrow(StoragePersistenceError);
    expect(getStorageHealth().volatile).toBe(true);
    expect(getStorageHealth().reason).toBe('unavailable');
    // read falls back to memory value written during failed set
    expect(safeLocalStorageGetItem('k')).toBe('v');
  });

  it('recovers to healthy after a successful probe/write', () => {
    reportStorageFailure(new Error('denied'));
    expect(getStorageHealth().volatile).toBe(true);
    const storage = new MemoryStorage();
    expect(probePersistentStorage(storage)).toBe(true);
    vi.stubGlobal('localStorage', storage);
    syncStorageHealth();
    expect(getStorageHealth().volatile).toBe(false);
    expect(getStorageHealth().persistent).toBe(true);
  });

  it('resilient storage keeps values in memory when set fails', () => {
    const storage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
      }),
      removeItem: vi.fn(),
    } as unknown as Storage;
    vi.stubGlobal('localStorage', storage);

    const resilient = createResilientStorage('test-store');
    expect(() => resilient.setItem('k', '{"a":1}')).not.toThrow();
    expect(getStorageHealth().volatile).toBe(true);
    // The value is still readable from memory fallback in the same session.
    expect(resilient.getItem('k')).toBe('{"a":1}');
  });

  it('resilient storage reads from localStorage when available', () => {
    const storage = new MemoryStorage();
    storage.setItem('k', 'value');
    vi.stubGlobal('localStorage', storage);
    const resilient = createResilientStorage('test-store');
    expect(resilient.getItem('k')).toBe('value');
  });
});
