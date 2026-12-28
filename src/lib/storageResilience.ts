export const ACTIVITY_STORAGE_KEY = 'wraith-activity-storage';
export const NOTIFICATIONS_STORAGE_KEY = 'wraith-notifications-storage';
export const OFFLINE_QUEUE_STORAGE_KEY = 'wraith-offline-queue';
export const PERSISTED_STORE_KEYS = [
  ACTIVITY_STORAGE_KEY,
  NOTIFICATIONS_STORAGE_KEY,
  OFFLINE_QUEUE_STORAGE_KEY,
] as const;

export type StorageFailureReason = 'unavailable' | 'quota' | 'unknown';

export interface StorageHealth {
  persistent: boolean;
  volatile: boolean;
  reason: StorageFailureReason | null;
  message: string | null;
  lastErrorAt: number | null;
}

export class StoragePersistenceError extends Error {
  readonly reason: StorageFailureReason;

  constructor(reason: StorageFailureReason, message: string, cause?: unknown) {
    super(message);
    this.name = 'StoragePersistenceError';
    this.reason = reason;
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

const VOLATILE_MESSAGE =
  'Browser storage is unavailable or full. Wraith is running in volatile mode: new activity, notifications, and offline queue items will stay in memory until storage is restored. Pending payments are not marked as safely persisted when a save fails.';

const DEFAULT_HEALTH: StorageHealth = {
  persistent: true,
  volatile: false,
  reason: null,
  message: null,
  lastErrorAt: null,
};

let health: StorageHealth = { ...DEFAULT_HEALTH };
const listeners = new Set<() => void>();
const memoryStores = new Map<string, Map<string, string>>();
const volatileDeletions = new Map<string, Set<string>>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

function setHealth(next: StorageHealth): void {
  const changed =
    next.persistent !== health.persistent ||
    next.volatile !== health.volatile ||
    next.reason !== health.reason ||
    next.message !== health.message ||
    next.lastErrorAt !== health.lastErrorAt;
  health = next;
  if (changed) emit();
}

function memoryStore(name: string): Map<string, string> {
  let store = memoryStores.get(name);
  if (!store) {
    store = new Map<string, string>();
    memoryStores.set(name, store);
  }
  return store;
}

export function subscribeStorageHealth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStorageHealth(): StorageHealth {
  return health;
}

export function isVolatileStorageMode(): boolean {
  return health.volatile;
}

export function storageHealthMessage(): string | null {
  return health.message;
}

function classifyStorageError(error: unknown): StorageFailureReason {
  if (error instanceof StoragePersistenceError) return error.reason;
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    const name = error.name.toLowerCase();
    const quotaCodes = new Set([22, 1014]);
    if (
      name.includes('quota') ||
      quotaCodes.has(error.code) ||
      name === 'ns_error_dom_quota_reached'
    ) {
      return 'quota';
    }
    if (name === 'securityerror' || name === 'notallowederror' || name === 'invalidstateerror') {
      return 'unavailable';
    }
  }
  if (error instanceof TypeError) return 'unavailable';
  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (message.includes('quota') || message.includes('full')) return 'quota';
  if (
    message.includes('localstorage') ||
    message.includes('storage') ||
    message.includes('access is denied') ||
    message.includes('not available')
  ) {
    return 'unavailable';
  }
  return 'unknown';
}

function messageForReason(reason: StorageFailureReason): string {
  if (reason === 'quota') {
    return 'Browser storage is full. Wraith switched to volatile mode so the app stays usable. Free browser storage or use recovery tools, then retry persistence. Pending payments are not marked as safely persisted when a save fails.';
  }
  if (reason === 'unavailable') {
    return 'Browser storage is disabled or blocked. Wraith switched to volatile mode so the app stays usable. Data created now stays in memory only until storage access is restored.';
  }
  return VOLATILE_MESSAGE;
}

export function reportStorageFailure(error: unknown, context?: string): StoragePersistenceError {
  const reason = classifyStorageError(error);
  const detail = error instanceof Error ? error.message : String(error);
  const message = messageForReason(reason);
  const wrapped =
    error instanceof StoragePersistenceError
      ? error
      : new StoragePersistenceError(
          reason,
          context ? `${message} (${context}: ${detail})` : message,
          error,
        );
  setHealth({
    persistent: false,
    volatile: true,
    reason,
    message,
    lastErrorAt: Date.now(),
  });
  return wrapped;
}

export function markStorageHealthy(): void {
  if (!health.volatile && health.persistent) return;
  setHealth({ ...DEFAULT_HEALTH });
}

function volatileDeletionSet(name: string): Set<string> {
  let keys = volatileDeletions.get(name);
  if (!keys) {
    keys = new Set<string>();
    volatileDeletions.set(name, keys);
  }
  return keys;
}

function bufferVolatileDeletion(name: string, key: string): void {
  memoryStore(name).delete(key);
  volatileDeletionSet(name).add(key);
}

function clearVolatileDeletion(name: string, key: string): void {
  const keys = volatileDeletions.get(name);
  if (!keys) return;
  keys.delete(key);
  if (keys.size === 0) volatileDeletions.delete(name);
}

function hasPendingVolatileDeletion(key: string): boolean {
  for (const keys of volatileDeletions.values()) {
    if (keys.has(key)) return true;
  }
  return false;
}

export function clearVolatileMemory(name?: string): void {
  if (name) {
    memoryStores.delete(name);
    volatileDeletions.delete(name);
    return;
  }
  memoryStores.clear();
  volatileDeletions.clear();
}

function getBrowserStorage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function probePersistentStorage(storage: Storage | null = getBrowserStorage()): boolean {
  if (!storage) return false;
  const probeKey = '__wraith_storage_probe__';
  try {
    storage.setItem(probeKey, '1');
    storage.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

function canUseStorage(storage: Storage | null): storage is Storage {
  return storage !== null && probePersistentStorage(storage);
}

export function flushVolatileMemoryToStorage(
  storage: Storage | null = getBrowserStorage(),
): boolean {
  if (!canUseStorage(storage)) {
    reportStorageFailure(new Error('localStorage is unavailable'), 'flush volatile memory');
    return false;
  }

  const pendingWrites: Array<{ storeName: string; key: string; value: string }> = [];
  for (const [storeName, store] of memoryStores.entries()) {
    for (const [key, value] of store.entries()) {
      pendingWrites.push({ storeName, key, value });
    }
  }
  const pendingDeletions: Array<{ storeName: string; key: string }> = [];
  for (const [storeName, keys] of volatileDeletions.entries()) {
    for (const key of keys) {
      pendingDeletions.push({ storeName, key });
    }
  }

  try {
    for (const entry of pendingWrites) {
      storage.setItem(entry.key, entry.value);
    }
    for (const entry of pendingDeletions) {
      storage.removeItem(entry.key);
    }
  } catch (error) {
    reportStorageFailure(error, 'flush volatile memory');
    return false;
  }

  for (const entry of pendingWrites) {
    memoryStores.get(entry.storeName)?.delete(entry.key);
  }
  for (const entry of pendingDeletions) {
    clearVolatileDeletion(entry.storeName, entry.key);
  }

  markStorageHealthy();
  return true;
}

function hasPendingVolatileWork(): boolean {
  return volatileDeletions.size > 0 || [...memoryStores.values()].some((store) => store.size > 0);
}

function recoverStorageAfterWrite(storage: Storage): void {
  if (hasPendingVolatileWork()) {
    flushVolatileMemoryToStorage(storage);
    return;
  }
  markStorageHealthy();
}

export function syncStorageHealth(): StorageHealth {
  const storage = getBrowserStorage();
  if (!storage) {
    reportStorageFailure(new Error('localStorage is unavailable'));
    return health;
  }
  if (!probePersistentStorage(storage)) {
    reportStorageFailure(new Error('localStorage rejected a probe write'));
    return health;
  }
  if (hasPendingVolatileWork()) {
    flushVolatileMemoryToStorage(storage);
    return health;
  }
  markStorageHealthy();
  return health;
}

export function safeLocalStorageGetItem(key: string): string | null {
  const memory = memoryStore('localStorage');
  if (hasPendingVolatileDeletion(key)) return null;
  // While volatile, a newer value may be buffered in memory even when the
  // browser store still holds an older (stale) value. Prefer the pending
  // in-memory value so callers never observe stale persisted data.
  if (health.volatile) {
    const pending = memory.get(key);
    if (pending !== undefined) return pending;
  }
  const storage = getBrowserStorage();
  if (!storage) {
    reportStorageFailure(new Error('localStorage is unavailable'));
    return memory.get(key) ?? null;
  }
  try {
    return storage.getItem(key);
  } catch (error) {
    reportStorageFailure(error, `read ${key}`);
    return memory.get(key) ?? null;
  }
}

export function safeLocalStorageSetItem(key: string, value: string): void {
  const storage = getBrowserStorage();
  if (!storage) {
    memoryStore('localStorage').set(key, value);
    throw reportStorageFailure(new Error('localStorage is unavailable'), `write ${key}`);
  }
  try {
    storage.setItem(key, value);
    memoryStore('localStorage').delete(key);
    clearVolatileDeletion('localStorage', key);
    if (health.volatile) recoverStorageAfterWrite(storage);
  } catch (error) {
    memoryStore('localStorage').set(key, value);
    clearVolatileDeletion('localStorage', key);
    throw reportStorageFailure(error, `write ${key}`);
  }
}

export function safeLocalStorageRemoveItem(key: string): void {
  memoryStore('localStorage').delete(key);
  const storage = getBrowserStorage();
  if (!storage) {
    bufferVolatileDeletion('localStorage', key);
    return;
  }
  try {
    storage.removeItem(key);
    clearVolatileDeletion('localStorage', key);
  } catch (error) {
    bufferVolatileDeletion('localStorage', key);
    reportStorageFailure(error, `remove ${key}`);
  }
}

export interface LocalStorageBufferState {
  value: string | undefined;
  deleted: boolean;
}

export function captureLocalStorageBufferState(key: string): LocalStorageBufferState {
  const memory = memoryStores.get('localStorage');
  const deletions = volatileDeletions.get('localStorage');
  return {
    value: memory?.get(key),
    deleted: deletions?.has(key) ?? false,
  };
}

export function restoreLocalStorageBufferState(key: string, state: LocalStorageBufferState): void {
  const memory = memoryStore('localStorage');
  if (state.value === undefined) {
    memory.delete(key);
  } else {
    memory.set(key, state.value);
  }
  if (state.deleted) {
    volatileDeletionSet('localStorage').add(key);
  } else {
    clearVolatileDeletion('localStorage', key);
  }
}

export interface ResilientStorage {
  getItem: (name: string) => string | null;
  setItem: (name: string, value: string) => void;
  removeItem: (name: string) => void;
}

/**
 * Storage adapter for Zustand persist. Reads fall back to in-memory values when
 * browser storage is unavailable or denies access. Writes update in-memory state
 * and then attempt persistence; failures switch the app to volatile mode and
 * throw so callers that need durability can detect the failure.
 */
export function createResilientStorage(name: string): ResilientStorage {
  // Reacquire the registered map per operation: flushVolatileMemoryToStorage()
  // may clear maps during recovery, and a closure-held map would detach from
  // the shared buffer on the next failed write.
  return {
    getItem(key) {
      const memory = memoryStore(name);
      if (hasPendingVolatileDeletion(key)) return null;
      // While volatile, a newer value may be buffered in memory even when the
      // browser store still holds an older (stale) value. Prefer the pending
      // in-memory value and do not overwrite it with stale persisted data.
      if (health.volatile) {
        const pending = memory.get(key);
        if (pending !== undefined) return pending;
      }
      const storage = getBrowserStorage();
      if (!storage) {
        reportStorageFailure(new Error('localStorage is unavailable'), `read ${key}`);
        return memory.get(key) ?? null;
      }
      try {
        return storage.getItem(key) ?? memory.get(key) ?? null;
      } catch (error) {
        reportStorageFailure(error, `read ${key}`);
        return memory.get(key) ?? null;
      }
    },
    setItem(key, value) {
      // Always keep the latest value in memory so the UI remains usable.
      const memory = memoryStore(name);
      memory.set(key, value);
      clearVolatileDeletion(name, key);
      const storage = getBrowserStorage();
      if (!storage) {
        reportStorageFailure(new Error('localStorage is unavailable'), `write ${key}`);
        return;
      }
      try {
        storage.setItem(key, value);
        memory.delete(key);
        if (health.volatile) {
          // A successful write after a failure flushes the rest of the buffer before recovery.
          recoverStorageAfterWrite(storage);
        }
      } catch (error) {
        reportStorageFailure(error, `write ${key}`);
      }
    },
    removeItem(key) {
      memoryStore(name).delete(key);
      const storage = getBrowserStorage();
      if (!storage) {
        bufferVolatileDeletion(name, key);
        return;
      }
      try {
        storage.removeItem(key);
        clearVolatileDeletion(name, key);
      } catch (error) {
        bufferVolatileDeletion(name, key);
        reportStorageFailure(error, `remove ${key}`);
      }
    },
  };
}

export function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}
