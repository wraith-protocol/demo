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

  it('flushes buffered volatile data before reporting recovery', () => {
    const denied = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw new DOMException('Denied', 'SecurityError');
      }),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(() => null),
      length: 0,
    } as unknown as Storage;
    vi.stubGlobal('localStorage', denied);

    const resilient = createResilientStorage('wraith-activity-storage');
    expect(() => resilient.setItem('state', '{"entries":[{"id":"tx-1"}]}')).not.toThrow();
    expect(getStorageHealth().volatile).toBe(true);

    const restored = new MemoryStorage();
    vi.stubGlobal('localStorage', restored);
    const next = syncStorageHealth();

    expect(next.volatile).toBe(false);
    expect(restored.getItem('state')).toBe('{"entries":[{"id":"tx-1"}]}');

    // Simulate reload: a new storage adapter reads from persisted localStorage.
    clearVolatileMemory();
    markStorageHealthy();
    const afterReload = createResilientStorage('wraith-activity-storage');
    expect(afterReload.getItem('state')).toBe('{"entries":[{"id":"tx-1"}]}');
  });

  it('does not report recovery after one write while another store is still buffered', () => {
    const denied = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw new DOMException('Denied', 'SecurityError');
      }),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(() => null),
      length: 0,
    } as unknown as Storage;
    vi.stubGlobal('localStorage', denied);

    const activity = createResilientStorage('wraith-activity-storage');
    const notifications = createResilientStorage('wraith-notifications-storage');
    activity.setItem('activity', 'tx-1');
    notifications.setItem('notifications', 'n-1');
    expect(getStorageHealth().volatile).toBe(true);

    const restored = new MemoryStorage();
    vi.stubGlobal('localStorage', restored);
    activity.setItem('activity', 'tx-2');

    expect(restored.getItem('activity')).toBe('tx-2');
    expect(restored.getItem('notifications')).toBe('n-1');
    expect(getStorageHealth().volatile).toBe(false);
    expect(getStorageHealth().persistent).toBe(true);
  });

  it('stays volatile when recovery write succeeds but flushing another store fails', () => {
    const blocked = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw new DOMException('Denied', 'SecurityError');
      }),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(() => null),
      length: 0,
    } as unknown as Storage;
    vi.stubGlobal('localStorage', blocked);

    const activity = createResilientStorage('wraith-activity-storage');
    const notifications = createResilientStorage('wraith-notifications-storage');
    activity.setItem('activity', 'tx-1');
    notifications.setItem('notifications', 'n-1');

    const partial = new MemoryStorage();
    const originalSetItem = partial.setItem.bind(partial);
    partial.setItem = (key: string, value: string) => {
      if (key === 'notifications') {
        throw Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
      }
      originalSetItem(key, value);
    };
    vi.stubGlobal('localStorage', partial);

    activity.setItem('activity', 'tx-2');

    expect(partial.getItem('activity')).toBe('tx-2');
    expect(partial.getItem('notifications')).toBeNull();
    expect(getStorageHealth().volatile).toBe(true);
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

  it('safeLocalStorage prefers pending memory over stale persisted value after a failed write', () => {
    const storage = new MemoryStorage();
    storage.setItem('k', 'old');
    const failing = {
      getItem: (key: string) => storage.getItem(key),
      setItem: () => {
        throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
      },
      removeItem: (key: string) => storage.removeItem(key),
      clear: () => storage.clear(),
      key: (index: number) => storage.key(index),
      length: storage.length,
    } as unknown as Storage;
    vi.stubGlobal('localStorage', failing);

    expect(() => safeLocalStorageSetItem('k', 'new')).toThrow();
    expect(getStorageHealth().volatile).toBe(true);

    // Storage is readable again but still holds the older value.
    vi.stubGlobal('localStorage', storage);
    expect(safeLocalStorageGetItem('k')).toBe('new');
  });

  it('resilient storage prefers pending memory over stale persisted value after a failed write', () => {
    const storage = new MemoryStorage();
    storage.setItem('k', 'old');
    const failing = {
      getItem: (key: string) => storage.getItem(key),
      setItem: () => {
        throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
      },
      removeItem: (key: string) => storage.removeItem(key),
      clear: () => storage.clear(),
      key: (index: number) => storage.key(index),
      length: storage.length,
    } as unknown as Storage;
    vi.stubGlobal('localStorage', failing);

    const resilient = createResilientStorage('test-store');
    expect(() => resilient.setItem('k', 'new')).not.toThrow();
    expect(getStorageHealth().volatile).toBe(true);

    // Storage is readable again but still holds the older value.
    vi.stubGlobal('localStorage', storage);
    expect(resilient.getItem('k')).toBe('new');
    // The buffered value is not overwritten by the stale persisted value.
    expect(resilient.getItem('k')).toBe('new');
  });
});
