import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({
  STELLAR_NETWORK: {
    horizonUrl: 'https://horizon-testnet.stellar.org',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: 'Test SDF Network ; September 2015',
  },
}));

vi.mock('./activityStore', () => ({
  useActivityStore: { getState: () => ({ updateStatus: vi.fn() }) },
}));

import { MAX_OFFLINE_QUEUE_ITEMS } from '../lib/offlineQueue';
import {
  clearVolatileMemory,
  getStorageHealth,
  markStorageHealthy,
  syncStorageHealth,
} from '../lib/storageResilience';
import { useOfflineQueueStore } from './offlineQueueStore';

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string) {
    return this.values.has(key) ? this.values.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  clear() {
    this.values.clear();
  }
}

function resetStore() {
  useOfflineQueueStore.setState({
    entries: [],
    phase: 'idle',
    lastReconciledAt: null,
    lastAppliedScan: null,
  });
}

describe('offlineQueueStore cap boundary', () => {
  beforeEach(() => {
    clearVolatileMemory();
    markStorageHealthy();
    vi.unstubAllGlobals();
    vi.stubGlobal('localStorage', new MemoryStorage());
    resetStore();
  });

  it('rejects the 51st entry when all 50 are still actionable', () => {
    const store = useOfflineQueueStore.getState();
    const accepted = Array.from({ length: MAX_OFFLINE_QUEUE_ITEMS }, (_, i) =>
      store.enqueuePaymentIntent({
        chain: 'stellar',
        recipient: `st:xlm:test-${i}`,
        amount: '10',
        source: 'form',
      }),
    );
    expect(accepted.every((e) => e !== null)).toBe(true);

    const rejected = useOfflineQueueStore.getState().enqueuePaymentIntent({
      chain: 'stellar',
      recipient: 'st:xlm:test-overflow',
      amount: '10',
      source: 'form',
    });

    // Explicit rejection: null, original 50 untouched, nothing dropped.
    expect(rejected).toBeNull();
    const entries = useOfflineQueueStore.getState().entries;
    const recipients = entries.map((e) => (e.payload as { recipient?: string }).recipient);
    expect(entries).toHaveLength(MAX_OFFLINE_QUEUE_ITEMS);
    expect(recipients).not.toContain('st:xlm:test-overflow');
    expect(recipients).toContain('st:xlm:test-0');
  });

  it('accepts again after discarding an entry', () => {
    const store = useOfflineQueueStore.getState();
    for (let i = 0; i < MAX_OFFLINE_QUEUE_ITEMS; i += 1) {
      store.enqueuePaymentIntent({
        chain: 'stellar',
        recipient: `st:xlm:test-${i}`,
        amount: '10',
        source: 'form',
      });
    }
    const [first] = useOfflineQueueStore.getState().entries;
    useOfflineQueueStore.getState().remove(first.id);

    const accepted = useOfflineQueueStore.getState().enqueuePaymentIntent({
      chain: 'stellar',
      recipient: 'st:xlm:test-after-discard',
      amount: '10',
      source: 'form',
    });
    expect(accepted).not.toBeNull();
    expect(useOfflineQueueStore.getState().entries).toHaveLength(MAX_OFFLINE_QUEUE_ITEMS);
  });

  it('does not report a pending payment as persisted when storage write fails', () => {
    const storage = new MemoryStorage();
    const originalSet = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      if (key === 'wraith-offline-queue') {
        throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
      }
      return originalSet(key, value);
    };
    vi.stubGlobal('localStorage', storage);
    resetStore();

    const queued = useOfflineQueueStore.getState().enqueuePaymentIntent({
      chain: 'stellar',
      recipient: 'st:xlm:test-fail',
      amount: '10',
      source: 'form',
    });

    expect(queued).toBeNull();
    expect(useOfflineQueueStore.getState().entries).toHaveLength(0);
  });

  it('does not resurrect a rejected enqueue after storage recovery or reload', async () => {
    const storage = new MemoryStorage();
    let writable = false;
    const originalSet = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      if (key === 'wraith-offline-queue' && !writable) {
        throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
      }
      return originalSet(key, value);
    };
    vi.stubGlobal('localStorage', storage);
    resetStore();

    const rejected = useOfflineQueueStore.getState().enqueuePaymentIntent({
      chain: 'stellar',
      recipient: 'st:xlm:test-rejected',
      amount: '10',
      source: 'form',
    });
    expect(rejected).toBeNull();
    expect(useOfflineQueueStore.getState().entries).toHaveLength(0);

    const signedRejected = useOfflineQueueStore.getState().enqueueSignedSubmit({
      chain: 'stellar',
      txHash: 'deadbeef',
      signedXdr: 'AAAA',
    });
    expect(signedRejected).toBeNull();
    expect(useOfflineQueueStore.getState().entries).toHaveLength(0);
    expect(getStorageHealth().volatile).toBe(true);

    writable = true;
    expect(syncStorageHealth().volatile).toBe(false);
    expect(storage.getItem('wraith-offline-queue')).toBeNull();
    expect(useOfflineQueueStore.getState().entries).toHaveLength(0);

    clearVolatileMemory();
    markStorageHealthy();
    vi.resetModules();
    const { useOfflineQueueStore: reloaded } = await import('./offlineQueueStore');
    expect(reloaded.getState().entries).toEqual([]);
  });

  it('flushes a queued entry removal buffered during a storage outage on recovery', async () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
    resetStore();

    const entry = useOfflineQueueStore.getState().enqueuePaymentIntent({
      chain: 'stellar',
      recipient: 'st:xlm:test-flush-remove',
      amount: '10',
      source: 'form',
    });
    expect(entry).not.toBeNull();
    expect(JSON.parse(storage.getItem('wraith-offline-queue')!).data).toHaveLength(1);

    let writable = false;
    const originalSet = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      if (key === 'wraith-offline-queue' && !writable) {
        throw Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
      }
      return originalSet(key, value);
    };

    useOfflineQueueStore.getState().remove(entry!.id);
    expect(getStorageHealth().volatile).toBe(true);

    writable = true;
    expect(syncStorageHealth().volatile).toBe(false);
    expect(JSON.parse(storage.getItem('wraith-offline-queue')!).data).toEqual([]);

    clearVolatileMemory();
    markStorageHealthy();
    vi.resetModules();
    const { useOfflineQueueStore: reloaded } = await import('./offlineQueueStore');
    expect(reloaded.getState().entries).toEqual([]);
  });

  it('does not enqueue when storage is unavailable', () => {
    vi.stubGlobal('localStorage', undefined);
    resetStore();

    const queued = useOfflineQueueStore.getState().enqueuePaymentIntent({
      chain: 'stellar',
      recipient: 'st:xlm:test-disabled',
      amount: '10',
      source: 'form',
    });

    expect(queued).toBeNull();
    expect(useOfflineQueueStore.getState().entries).toHaveLength(0);
  });
});
