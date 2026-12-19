import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearVolatileMemory, markStorageHealthy } from '@/lib/storageResilience';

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

describe('activityStore storage resilience', () => {
  beforeEach(() => {
    vi.resetModules();
    clearVolatileMemory();
    markStorageHealthy();
    vi.unstubAllGlobals();
  });

  it('keeps UI usable when localStorage is disabled', async () => {
    vi.stubGlobal('localStorage', undefined);
    const { useActivityStore } = await import('./activityStore');
    const { getStorageHealth } = await import('@/lib/storageResilience');

    useActivityStore.getState().addEntry({
      id: 'tx-1',
      chain: 'stellar',
      wallet: 'GABC',
      kind: 'stealth-send',
      direction: 'out',
      status: 'pending',
      timestamp: Date.now(),
    });

    expect(useActivityStore.getState().entries).toHaveLength(1);
    expect(getStorageHealth().volatile).toBe(true);
  });

  it('does not lose existing in-memory entries when persistence quota is exceeded', async () => {
    const storage = new MemoryStorage();
    const originalSet = storage.setItem.bind(storage);
    let fail = false;
    storage.setItem = (k: string, v: string) => {
      if (fail)
        throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
      return originalSet(k, v);
    };
    vi.stubGlobal('localStorage', storage);
    const { useActivityStore } = await import('./activityStore');
    const { getStorageHealth } = await import('@/lib/storageResilience');

    useActivityStore.getState().addEntry({
      id: 'tx-1',
      chain: 'stellar',
      wallet: 'GABC',
      kind: 'stealth-send',
      direction: 'out',
      status: 'pending',
      timestamp: 1,
    });
    fail = true;
    useActivityStore.getState().addEntry({
      id: 'tx-2',
      chain: 'stellar',
      wallet: 'GABC',
      kind: 'stealth-send',
      direction: 'out',
      status: 'pending',
      timestamp: 2,
    });

    const ids = useActivityStore.getState().entries.map((e) => e.id);
    expect(ids).toContain('tx-1');
    expect(ids).toContain('tx-2');
    expect(getStorageHealth().volatile).toBe(true);
    expect(getStorageHealth().reason).toBe('quota');
  });

  it('rehydrates after storage is restored without leaking stale volatile memory across reset', async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
    const mod1 = await import('./activityStore');
    mod1.useActivityStore.getState().addEntry({
      id: 'persisted',
      chain: 'stellar',
      wallet: 'GABC',
      kind: 'stealth-send',
      direction: 'out',
      status: 'confirmed',
      timestamp: 1,
    });

    // Simulate reload: reset modules but keep storage.
    vi.resetModules();
    clearVolatileMemory();
    markStorageHealthy();
    vi.stubGlobal('localStorage', storage);
    const mod2 = await import('./activityStore');
    // Zustand persist rehydrates async; wait a tick.
    await new Promise((r) => setTimeout(r, 0));
    expect(mod2.useActivityStore.getState().entries.some((e) => e.id === 'persisted')).toBe(true);
  });

  it('does not leak old-wallet data after volatile clear and reload', async () => {
    // Volatile session (disabled storage) stores wallet-specific data in memory.
    vi.stubGlobal('localStorage', undefined);
    const mod1 = await import('./activityStore');
    mod1.useActivityStore.getState().addEntry({
      id: 'volatile-old-wallet',
      chain: 'stellar',
      wallet: 'GOLD',
      kind: 'stealth-receive',
      direction: 'in',
      status: 'confirmed',
      timestamp: 1,
    });
    expect(mod1.useActivityStore.getState().entries).toHaveLength(1);

    // Simulate reload/recovery: module reset + volatile memory cleared.
    vi.resetModules();
    clearVolatileMemory();
    markStorageHealthy();
    const storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
    const mod2 = await import('./activityStore');
    await new Promise((r) => setTimeout(r, 0));

    expect(mod2.useActivityStore.getState().entries).toHaveLength(0);
    expect(storage.getItem('wraith-activity-storage')).toBeNull();
  });
});
