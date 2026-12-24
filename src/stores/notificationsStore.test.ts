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

describe('notificationsStore storage resilience', () => {
  beforeEach(() => {
    vi.resetModules();
    clearVolatileMemory();
    markStorageHealthy();
    vi.unstubAllGlobals();
  });

  it('records notifications in memory when storage throws', async () => {
    const storage = new MemoryStorage();
    storage.setItem = () => {
      throw Object.assign(new Error('disabled'), { name: 'SecurityError' });
    };
    vi.stubGlobal('localStorage', storage);
    const { useNotificationsStore } = await import('./notificationsStore');
    const { getStorageHealth } = await import('@/lib/storageResilience');

    useNotificationsStore.getState().addNotification({
      id: 'n1',
      owner: 'a'.repeat(64),
      network: 'stellar-testnet',
      title: 'Payment received',
      body: '1 XLM',
      timestamp: Date.now(),
    });

    expect(useNotificationsStore.getState().notifications).toHaveLength(1);
    expect(
      useNotificationsStore
        .getState()
        .unreadCount({ owner: 'a'.repeat(64), network: 'stellar-testnet' }),
    ).toBe(1);
    expect(getStorageHealth().volatile).toBe(true);
  });
});
