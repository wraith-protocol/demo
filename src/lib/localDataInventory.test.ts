import { describe, expect, it } from 'vitest';
import {
  FULL_RESET_CONFIRMATION_PHRASE,
  INVENTORY_CATEGORIES,
  INVENTORY_LAYERS,
  LOCAL_DATA_EXPORT_SCHEMA,
  LOCAL_DATA_EXPORT_SCHEMA_VERSION,
  LocalDataDeletionBlockedError,
  LocalDataResetStaleError,
  InventoryScopeError,
  buildLocalDataExport,
  buildLocalDataInventory,
  createLocalDataScope,
  deleteLocalData,
  executeFullLocalReset,
  previewFullLocalReset,
  resolveUnresolvedInventoryItem,
  type CacheStorageInventory,
  type CacheStorageInventoryRecord,
  type IndexedDbInventory,
  type IndexedDbInventoryRecord,
  type InventoryEnvironment,
  type InventoryStorage,
  type ServiceWorkerInventory,
  type ServiceWorkerInventoryRecord,
} from '@/lib/localDataInventory';

const STELLAR_A = `G${'A'.repeat(55)}`;
const STELLAR_B = `G${'B'.repeat(55)}`;
const EVM_A = `0x${'a'.repeat(40)}`;
const EVM_NETWORK = '2651420';

class MemoryStorage implements InventoryStorage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.values.has(key) ? this.values.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value));
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  keys(): string[] {
    return [...this.values.keys()];
  }
}

class MemoryIndexedDb implements IndexedDbInventory {
  private readonly records = new Map<string, IndexedDbInventoryRecord>();

  private static id(database: string, store: string, key: string): string {
    return `${database}\u0000${store}\u0000${key}`;
  }

  put(database: string, store: string, key: string, value: unknown): void {
    this.records.set(MemoryIndexedDb.id(database, store, key), {
      database,
      store,
      key,
      value,
    });
  }

  has(database: string, store: string, key: string): boolean {
    return this.records.has(MemoryIndexedDb.id(database, store, key));
  }

  snapshot(): IndexedDbInventoryRecord[] {
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  async listRecords(): Promise<IndexedDbInventoryRecord[]> {
    return this.snapshot();
  }

  async deleteRecord(database: string, store: string, key: string): Promise<void> {
    this.records.delete(MemoryIndexedDb.id(database, store, key));
  }
}

class MemoryCaches implements CacheStorageInventory {
  private readonly entries = new Map<string, string[]>();

  put(name: string, entries: string[] = []): void {
    this.entries.set(name, entries);
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  async list(): Promise<CacheStorageInventoryRecord[]> {
    return [...this.entries.entries()].map(([name, entries]) => ({
      name,
      entries: [...entries],
    }));
  }

  async delete(name: string): Promise<void> {
    this.entries.delete(name);
  }
}

class MemoryServiceWorker implements ServiceWorkerInventory {
  registrations: ServiceWorkerInventoryRecord[] = [];

  add(record: ServiceWorkerInventoryRecord): void {
    this.registrations.push(record);
  }

  async list(): Promise<ServiceWorkerInventoryRecord[]> {
    return this.registrations.map((record) => ({ ...record }));
  }

  async remove(id: string): Promise<void> {
    this.registrations = this.registrations.filter((record) => record.id !== id);
  }
}

function createEnv() {
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const indexedDB = new MemoryIndexedDb();
  const caches = new MemoryCaches();
  const serviceWorker = new MemoryServiceWorker();
  const env: InventoryEnvironment = {
    localStorage,
    sessionStorage,
    indexedDB,
    caches,
    serviceWorker,
    runtimeBlockReason: () => null,
  };
  return { env, localStorage, sessionStorage, indexedDB, caches, serviceWorker };
}

function labelValue(stealthAddress: string, label: string) {
  return JSON.stringify({
    stealthAddress,
    label,
    tags: ['demo'],
    createdAt: 1,
  });
}

function zustand(value: unknown) {
  return JSON.stringify({ state: value, version: 0 });
}

describe('local data inventory', () => {
  it('inventories every category across storage layers and keeps wallet scopes separate', async () => {
    const ctx = createEnv();
    const { localStorage, sessionStorage, indexedDB, caches, serviceWorker } = ctx;

    localStorage.setItem(
      'wraith-contacts',
      JSON.stringify({
        version: 1,
        data: [{ address: STELLAR_B, name: 'Bob', addedAt: 1 }],
      }),
    );
    localStorage.setItem(`${STELLAR_A}:stealth-1`, labelValue('stealth-1', 'Mine'));
    localStorage.setItem(`${STELLAR_B}:stealth-2`, labelValue('stealth-2', 'Theirs'));
    localStorage.setItem(`wraith-stellar-scan-cursor:${STELLAR_A}`, '42');
    localStorage.setItem(`wraith-stellar-scan-cursor:${STELLAR_B}`, '7');
    localStorage.setItem(
      'wraith-notifications-storage',
      zustand({
        notifications: [
          { id: 'n1', title: 'Payment', body: 'Received', timestamp: 1, read: false },
        ],
      }),
    );
    localStorage.setItem(
      'wraith-activity-storage',
      zustand({
        entries: [
          {
            id: 'act-a',
            chain: 'stellar',
            wallet: STELLAR_A,
            kind: 'stealth-receive',
            direction: 'in',
            status: 'confirmed',
            timestamp: 2,
          },
          {
            id: 'act-b',
            chain: 'stellar',
            wallet: STELLAR_B,
            kind: 'stealth-receive',
            direction: 'in',
            status: 'confirmed',
            timestamp: 3,
          },
        ],
      }),
    );
    localStorage.setItem(
      'wraith-offline-queue',
      JSON.stringify({
        version: 1,
        data: [
          {
            id: 'q1',
            kind: 'payment-intent',
            policy: 'safe-to-queue',
            status: 'queued',
            createdAt: 1,
            updatedAt: 1,
            attempts: 0,
            maxAttempts: 5,
            payload: {
              chain: 'stellar',
              recipient: STELLAR_B,
              amount: '2',
              source: 'form',
            },
          },
        ],
      }),
    );
    localStorage.setItem(
      'wraith-name-auction-watchlist.vault',
      JSON.stringify({ version: 1, salt: 'salt', iv: 'iv', ciphertext: 'ct' }),
    );
    localStorage.setItem(
      `wraith:stellar-vault-deposits:v1:${STELLAR_A}`,
      JSON.stringify([{ depositId: 'dep-1', sender: STELLAR_A }]),
    );
    localStorage.setItem(
      `wraith:stellar-vault-recipient-deposits:net:contract:${STELLAR_A}`,
      JSON.stringify({ version: 1, data: [{ depositId: 'dep-2' }] }),
    );
    localStorage.setItem(
      'wraith-split-templates',
      JSON.stringify({ type: 'wraith-split-templates', version: 1, templates: [{ id: 't1' }] }),
    );
    localStorage.setItem(
      'wraith-schedule-storage',
      zustand({ schedules: [{ id: 's1', status: 'active' }] }),
    );
    localStorage.setItem('wraith-theme', 'dark');
    localStorage.setItem('wraith:passkey:credentialId', 'credential');
    localStorage.setItem('unrelated-app-key', 'keep');

    sessionStorage.setItem(
      'wraith-send-draft:stellar:recipient',
      JSON.stringify({ version: 1, data: STELLAR_B }),
    );
    sessionStorage.setItem('foreign-session-key', 'keep');

    indexedDB.put('wraith-stellar-notifications', 'viewing-keys', STELLAR_A, {
      publicKey: STELLAR_A,
      lastScannedLedger: 50,
      timestamp: 1,
    });
    indexedDB.put('wraith-stellar-notifications', 'viewing-keys', STELLAR_B, {
      publicKey: STELLAR_B,
      lastScannedLedger: 60,
      timestamp: 1,
    });
    indexedDB.put('wraith-scan-keys', 'sealed-keys', STELLAR_A, {
      publicKey: STELLAR_A,
      version: 1,
      iv: new Uint8Array([1]),
      ciphertext: new Uint8Array([2]),
      sealedAt: 1,
    });
    indexedDB.put('wraith-key-vault', 'entries', 'vault-entry', {
      iv: 'iv',
      ciphertext: 'ct',
    });

    caches.put('wraith-precache-v3', ['https://app.test/index.html']);
    caches.put('foreign-cache', ['https://other.test/']);
    serviceWorker.add({
      id: 'https://app.test/',
      scriptURL: 'https://app.test/app-sw.js',
      state: 'activated',
      owned: true,
    });
    serviceWorker.add({
      id: 'https://other.test/',
      scriptURL: 'https://other.test/other-sw.js',
      owned: false,
    });

    const scope = createLocalDataScope('stellar', 'testnet', STELLAR_A);
    const inventory = await buildLocalDataInventory(scope, ctx.env);

    expect(new Set(inventory.items.map((item) => item.category))).toEqual(
      new Set(INVENTORY_CATEGORIES),
    );
    expect(inventory.blockers).toEqual([]);
    expect(inventory.items.some((item) => item.key.includes('unrelated-app-key'))).toBe(false);
    expect(inventory.items.some((item) => item.key.includes('foreign-session-key'))).toBe(false);
    expect(inventory.items.some((item) => item.key.includes('foreign-cache'))).toBe(false);
    expect(inventory.items.some((item) => item.key.includes('other-sw.js'))).toBe(false);

    expect(
      inventory.inScopeItems.filter((item) => item.category === 'labels').map((item) => item.key),
    ).toEqual([`${STELLAR_A}:stealth-1`]);
    expect(inventory.items.some((item) => item.key === `${STELLAR_B}:stealth-2`)).toBe(true);
    expect(inventory.sharedItems.some((item) => item.key === 'wraith-contacts')).toBe(true);
    expect(inventory.sharedItems.some((item) => item.key.includes(STELLAR_B))).toBe(false);
    expect(
      inventory.inScopeItems.some(
        (item) => item.category === 'activity' && item.id.includes('act-a'),
      ),
    ).toBe(true);
    expect(
      inventory.inScopeItems.some(
        (item) => item.category === 'activity' && item.id.includes('act-b'),
      ),
    ).toBe(false);
  });

  it('deletes selected records only for the active wallet across localStorage, IDB, caches, and the service worker', async () => {
    const ctx = createEnv();
    const { localStorage, indexedDB, caches, serviceWorker } = ctx;

    localStorage.setItem(`${STELLAR_A}:sa`, labelValue('sa', 'A'));
    localStorage.setItem(`${STELLAR_B}:sb`, labelValue('sb', 'B'));
    localStorage.setItem(`wraith-stellar-scan-cursor:${STELLAR_A}`, '11');
    localStorage.setItem(`wraith-stellar-scan-cursor:${STELLAR_B}`, '22');
    localStorage.setItem(
      `wraith:stellar-vault-deposits:v1:${STELLAR_A}`,
      JSON.stringify([{ depositId: 'dep-a' }]),
    );
    localStorage.setItem(
      `wraith:stellar-vault-deposits:v1:${STELLAR_B}`,
      JSON.stringify([{ depositId: 'dep-b' }]),
    );
    localStorage.setItem(
      'wraith-activity-storage',
      zustand({
        entries: [
          {
            id: 'act-a',
            chain: 'stellar',
            wallet: STELLAR_A,
            kind: 'stealth-receive',
            direction: 'in',
            status: 'confirmed',
            timestamp: 1,
          },
          {
            id: 'act-b',
            chain: 'stellar',
            wallet: STELLAR_B,
            kind: 'stealth-receive',
            direction: 'in',
            status: 'confirmed',
            timestamp: 2,
          },
        ],
      }),
    );

    indexedDB.put('wraith-stellar-notifications', 'viewing-keys', STELLAR_A, {
      publicKey: STELLAR_A,
      timestamp: 1,
    });
    indexedDB.put('wraith-stellar-notifications', 'viewing-keys', STELLAR_B, {
      publicKey: STELLAR_B,
      timestamp: 1,
    });
    indexedDB.put('wraith-scan-keys', 'sealed-keys', STELLAR_A, {
      publicKey: STELLAR_A,
      version: 1,
      iv: new Uint8Array([1]),
      ciphertext: new Uint8Array([2]),
      sealedAt: 1,
    });
    indexedDB.put('wraith-scan-keys', 'sealed-keys', STELLAR_B, {
      publicKey: STELLAR_B,
      version: 1,
      iv: new Uint8Array([1]),
      ciphertext: new Uint8Array([2]),
      sealedAt: 1,
    });
    indexedDB.put('wraith-scan-keys', 'wrapping-keys', STELLAR_A, 'wrapping-a');
    indexedDB.put('wraith-scan-keys', 'wrapping-keys', STELLAR_B, 'wrapping-b');

    caches.put('wraith-runtime-v3', ['https://app.test/data']);
    caches.put('foreign-cache', ['https://other.test/data']);
    serviceWorker.add({
      id: 'https://app.test/',
      scriptURL: 'https://app.test/app-sw.js',
      owned: true,
      state: 'activated',
    });
    serviceWorker.add({
      id: 'https://other.test/',
      scriptURL: 'https://other.test/other-sw.js',
      owned: false,
    });

    const scopeA = createLocalDataScope('stellar', 'testnet', STELLAR_A);
    const scopeB = createLocalDataScope('stellar', 'testnet', STELLAR_B);
    const before = await buildLocalDataInventory(scopeA, ctx.env);
    const labelB = before.items.find((item) => item.key === `${STELLAR_B}:sb`)!;

    await expect(
      deleteLocalData({ scope: scopeA, itemIds: [labelB.id], env: ctx.env }),
    ).rejects.toBeInstanceOf(InventoryScopeError);

    const selectedIds = [...before.inScopeItems, ...before.sharedItems].map((item) => item.id);
    const result = await deleteLocalData({
      scope: scopeA,
      itemIds: selectedIds,
      includeShared: true,
      env: ctx.env,
    });
    expect(result.deletedIds).toHaveLength(selectedIds.length);

    expect(localStorage.getItem(`${STELLAR_A}:sa`)).toBeNull();
    expect(localStorage.getItem(`wraith-stellar-scan-cursor:${STELLAR_A}`)).toBeNull();
    expect(localStorage.getItem(`wraith:stellar-vault-deposits:v1:${STELLAR_A}`)).toBeNull();
    expect(localStorage.getItem(`${STELLAR_B}:sb`)).not.toBeNull();
    expect(localStorage.getItem(`wraith-stellar-scan-cursor:${STELLAR_B}`)).not.toBeNull();
    expect(localStorage.getItem(`wraith:stellar-vault-deposits:v1:${STELLAR_B}`)).not.toBeNull();
    const activity = JSON.parse(localStorage.getItem('wraith-activity-storage')!) as {
      state: { entries: Array<{ id: string }> };
    };
    expect(activity.state.entries.map((entry) => entry.id)).toEqual(['act-b']);

    expect(indexedDB.has('wraith-stellar-notifications', 'viewing-keys', STELLAR_A)).toBe(false);
    expect(indexedDB.has('wraith-scan-keys', 'sealed-keys', STELLAR_A)).toBe(false);
    expect(indexedDB.has('wraith-scan-keys', 'wrapping-keys', STELLAR_A)).toBe(false);
    expect(indexedDB.has('wraith-stellar-notifications', 'viewing-keys', STELLAR_B)).toBe(true);
    expect(indexedDB.has('wraith-scan-keys', 'sealed-keys', STELLAR_B)).toBe(true);
    expect(indexedDB.has('wraith-scan-keys', 'wrapping-keys', STELLAR_B)).toBe(true);

    expect(caches.has('wraith-runtime-v3')).toBe(false);
    expect(caches.has('foreign-cache')).toBe(true);
    expect(serviceWorker.registrations.map((record) => record.id)).toEqual(['https://other.test/']);

    const remainingB = await buildLocalDataInventory(scopeB, ctx.env);
    expect(remainingB.inScopeItems).toHaveLength(7);
  });

  it('exports a versioned disclosure document that withholds secrets, ciphertext, and signed envelopes', async () => {
    const ctx = createEnv();
    const { localStorage, caches } = ctx;
    const secretSeed = `S${'A'.repeat(55)}`;

    localStorage.setItem(`wraith-stellar-scan-cursor:${STELLAR_A}`, '123');
    localStorage.setItem(`${STELLAR_A}:stealth-1`, labelValue('stealth-1', 'Safe label'));
    localStorage.setItem(`${STELLAR_B}:stealth-2`, labelValue('stealth-2', 'Other wallet'));
    localStorage.setItem('wraith:passkey:credentialId', 'credential-id-secret');
    localStorage.setItem(
      'wraith-name-auction-watchlist.vault',
      JSON.stringify({
        version: 1,
        salt: 'salt-secret',
        iv: 'iv-secret',
        ciphertext: 'ciphertext-secret',
      }),
    );
    localStorage.setItem(
      'wraith-offline-queue',
      JSON.stringify({
        version: 1,
        data: [
          {
            id: 'signed-1',
            kind: 'signed-submit',
            policy: 'signing-required',
            status: 'done',
            createdAt: 1,
            updatedAt: 2,
            attempts: 0,
            maxAttempts: 5,
            payload: {
              chain: 'stellar',
              txHash: `0x${'1'.repeat(64)}`,
              signedXdr: 'SIGNED_ENVELOPE_SECRET',
            },
          },
        ],
      }),
    );
    localStorage.setItem(
      'wraith-activity-storage',
      zustand({
        entries: [
          {
            id: 'act-1',
            chain: 'stellar',
            wallet: STELLAR_A,
            kind: 'stealth-receive',
            direction: 'in',
            status: 'confirmed',
            timestamp: 1,
            metadata: {
              memo: `paid with ${secretSeed}`,
              signedXdr: 'RAW_ENVELOPE',
            },
          },
        ],
      }),
    );
    caches.put('wraith-runtime-v3', ['https://example.test/?token=querysecretvalue']);

    const scope = createLocalDataScope('stellar', 'testnet', STELLAR_A);
    const inventory = await buildLocalDataInventory(scope, ctx.env);
    const labelB = inventory.items.find((item) => item.key === `${STELLAR_B}:stealth-2`)!;

    await expect(
      buildLocalDataExport({ scope, selectedIds: [labelB.id], env: ctx.env }),
    ).rejects.toBeInstanceOf(InventoryScopeError);

    const doc = await buildLocalDataExport({ scope, env: ctx.env });
    expect(doc.schema).toBe(LOCAL_DATA_EXPORT_SCHEMA);
    expect(doc.version).toBe(LOCAL_DATA_EXPORT_SCHEMA_VERSION);
    expect(doc.scope).toEqual(scope);
    expect(doc.includedCategories).toEqual(
      expect.arrayContaining(['labels', 'cursor', 'activity', 'appCaches']),
    );
    expect(doc.includedCategories).not.toContain('security');
    expect(doc.includedCategories).not.toContain('auctionData');
    expect(doc.includedCategories).not.toContain('offlineIntents');
    expect(doc.excludedCategories).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'security' }),
        expect.objectContaining({ category: 'auctionData' }),
        expect.objectContaining({ category: 'offlineIntents' }),
      ]),
    );
    expect(doc.disclosure.itemCount).toBe(doc.items.length);
    expect(doc.disclosure.redactedItemCount).toBe(doc.items.filter((item) => item.redacted).length);
    expect(doc.disclosure.note).toMatch(/redact/i);

    for (const item of doc.items.filter((candidate) =>
      ['security', 'auctionData', 'offlineIntents'].includes(candidate.category),
    )) {
      expect(item.redacted).toBe(true);
      expect('value' in item).toBe(false);
    }

    const activity = doc.items.find((item) => item.category === 'activity')!;
    expect(activity.redacted).toBe(false);
    const activityValue = activity.value as {
      metadata: { memo: string; signedXdr: string };
    };
    expect(activityValue.metadata.memo).toContain('[REDACTED:');
    expect(activityValue.metadata.signedXdr).toBe('[OMITTED]');

    const cacheItem = doc.items.find((item) => item.category === 'appCaches')!;
    expect(JSON.stringify(cacheItem.value)).not.toContain('querysecretvalue');

    const serialized = JSON.stringify(doc);
    expect(serialized).not.toContain(secretSeed);
    expect(serialized).not.toContain('credential-id-secret');
    expect(serialized).not.toContain('ciphertext-secret');
    expect(serialized).not.toContain('SIGNED_ENVELOPE_SECRET');
    expect(serialized).not.toContain('RAW_ENVELOPE');
    expect(serialized).not.toContain('querysecretvalue');
  });

  it('requires explicit resolution of active or ambiguous transactions before deletion', async () => {
    const ctx = createEnv();
    const { localStorage } = ctx;
    const draftKey = 'd'.repeat(64);

    localStorage.setItem(`${EVM_A}:stealth-x`, labelValue('stealth-x', 'Mine'));
    localStorage.setItem(
      'wraith-submission-idempotency-v1',
      JSON.stringify({
        version: 1,
        operations: {
          op1: {
            operationId: 'op1',
            draftKey,
            status: 'submitted',
            txHash: `0x${'1'.repeat(64)}`,
            signedEnvelope: 'SIGNED_SUBMIT_SECRET',
            scope: { chain: 'evm', network: EVM_NETWORK, account: EVM_A },
            identity: { kind: 'evm', chainId: 2651420, from: EVM_A, nonce: 1 },
          },
        },
        drafts: { [draftKey]: 'op1' },
      }),
    );
    localStorage.setItem(
      'wraith-offline-queue',
      JSON.stringify({
        version: 1,
        data: [
          {
            id: 'held-1',
            kind: 'signed-submit',
            policy: 'signing-required',
            status: 'queued',
            createdAt: 1,
            updatedAt: 1,
            attempts: 0,
            maxAttempts: 5,
            payload: {
              chain: 'stellar',
              txHash: `0x${'2'.repeat(64)}`,
              signedXdr: 'HELD_SIGNED_ENVELOPE',
            },
          },
          {
            id: 'review-1',
            kind: 'payment-intent',
            policy: 'safe-to-queue',
            status: 'needs-review',
            createdAt: 1,
            updatedAt: 1,
            attempts: 0,
            maxAttempts: 5,
            payload: {
              chain: 'stellar',
              recipient: STELLAR_A,
              amount: '1',
              source: 'form',
            },
          },
        ],
      }),
    );

    const evmScope = createLocalDataScope('horizen', EVM_NETWORK, EVM_A);
    const inventory = await buildLocalDataInventory(evmScope, ctx.env);
    expect(inventory.blockers).toHaveLength(3);
    expect(inventory.blockers.some((item) => item.id.includes('operation:op1'))).toBe(true);
    expect(inventory.blockers.some((item) => item.id.includes('entry:held-1'))).toBe(true);
    expect(inventory.blockers.some((item) => item.id.includes('entry:review-1'))).toBe(true);

    await expect(deleteLocalData({ scope: evmScope, env: ctx.env })).rejects.toBeInstanceOf(
      LocalDataDeletionBlockedError,
    );
    expect(localStorage.getItem(`${EVM_A}:stealth-x`)).not.toBeNull();

    const operationBlocker = inventory.blockers.find((item) => item.id.includes('operation:op1'))!;
    await resolveUnresolvedInventoryItem(operationBlocker.id, evmScope, ctx.env);
    expect(localStorage.getItem('wraith-submission-idempotency-v1')).toBeNull();

    const afterResolve = await buildLocalDataInventory(evmScope, ctx.env);
    expect(afterResolve.inScopeItems).toHaveLength(1);
    await deleteLocalData({ scope: evmScope, env: ctx.env });
    expect(localStorage.getItem(`${EVM_A}:stealth-x`)).toBeNull();

    const stellarScope = createLocalDataScope('stellar', 'testnet', STELLAR_A);
    const queueInventory = await buildLocalDataInventory(stellarScope, ctx.env);
    expect(queueInventory.blockers).toHaveLength(2);

    const blockedPreview = await previewFullLocalReset(stellarScope, ctx.env);
    expect(blockedPreview.blockers).toHaveLength(2);
    await expect(
      executeFullLocalReset({
        preview: blockedPreview,
        confirmation: FULL_RESET_CONFIRMATION_PHRASE,
        env: ctx.env,
      }),
    ).rejects.toBeInstanceOf(LocalDataDeletionBlockedError);
    expect(localStorage.getItem('wraith-offline-queue')).not.toBeNull();

    for (const blocker of queueInventory.blockers) {
      await resolveUnresolvedInventoryItem(blocker.id, stellarScope, ctx.env);
    }
    expect(localStorage.getItem('wraith-offline-queue')).toBeNull();

    localStorage.setItem(`${STELLAR_A}:stealth-after`, labelValue('stealth-after', 'After'));
    const afterPreview = await previewFullLocalReset(stellarScope, ctx.env);
    expect(afterPreview.totalItems).toBe(1);
    const result = await executeFullLocalReset({
      preview: afterPreview,
      confirmation: FULL_RESET_CONFIRMATION_PHRASE,
      env: ctx.env,
    });
    expect(result.deletedIds).toEqual(afterPreview.items.map((item) => item.id));
  });

  it('previews an exact full-reset summary and rejects wrong or stale confirmation', async () => {
    const ctx = createEnv();
    const { localStorage, sessionStorage, indexedDB, caches, serviceWorker } = ctx;

    localStorage.setItem(`${STELLAR_A}:sa`, labelValue('sa', 'A'));
    localStorage.setItem(`${STELLAR_B}:sb`, labelValue('sb', 'B'));
    localStorage.setItem(
      'wraith-contacts',
      JSON.stringify({ version: 1, data: [{ address: STELLAR_A, name: 'Alice', addedAt: 1 }] }),
    );
    localStorage.setItem(
      'wraith-name-auction-watchlist.vault',
      JSON.stringify({ version: 1, salt: 'salt', iv: 'iv', ciphertext: 'ct' }),
    );
    localStorage.setItem('unrelated-app-key', 'keep');
    sessionStorage.setItem(
      'wraith-send-draft:stellar:amount',
      JSON.stringify({ version: 1, data: '1' }),
    );
    sessionStorage.setItem('foreign-session', 'keep');
    indexedDB.put('wraith-stellar-notifications', 'viewing-keys', STELLAR_A, {
      publicKey: STELLAR_A,
      lastScannedLedger: 5,
      timestamp: 1,
    });
    indexedDB.put('wraith-key-vault', 'entries', 'entry-1', { iv: 'iv', ciphertext: 'ct' });
    indexedDB.put('foreign-db', 'items', 'foreign-1', { keep: true });
    caches.put('wraith-precache-v3', []);
    caches.put('foreign-cache', []);
    serviceWorker.add({
      id: 'https://app.test/',
      scriptURL: 'https://app.test/app-sw.js',
      state: 'activated',
      owned: true,
    });
    serviceWorker.add({
      id: 'https://other.test/',
      scriptURL: 'https://other.test/other-sw.js',
      owned: false,
    });

    const scope = createLocalDataScope('stellar', 'testnet', STELLAR_A);
    const preview = await previewFullLocalReset(scope, ctx.env);

    expect(preview.totalItems).toBe(9);
    expect(preview.scopedItems).toBe(2);
    expect(preview.sharedItems).toBe(6);
    expect(preview.otherScopeItems).toBe(1);
    expect(preview.confirmationPhrase).toBe(FULL_RESET_CONFIRMATION_PHRASE);
    expect(preview.blockers).toEqual([]);
    expect(preview.items).toHaveLength(9);
    expect(preview.countsByLayer).toEqual({
      localStorage: 4,
      sessionStorage: 1,
      indexedDB: 2,
      cacheStorage: 1,
      serviceWorker: 1,
    });
    expect(preview.countsByCategory).toEqual({
      contacts: 1,
      labels: 2,
      cursor: 0,
      notifications: 0,
      activity: 0,
      offlineIntents: 0,
      auctionData: 1,
      vaultMetadata: 1,
      serviceWorker: 2,
      appCaches: 1,
      preferences: 0,
      drafts: 1,
      security: 0,
    });
    expect(INVENTORY_LAYERS.every((layer) => layer in preview.countsByLayer)).toBe(true);

    const summary = preview.summaryLines.join('\n');
    expect(summary).toContain(`9 items across 5 storage layers`);
    expect(summary).toContain(`2 scoped to stellar/testnet/${STELLAR_A}`);
    expect(summary).toContain('6 shared app records');
    expect(summary).toContain('1 record belonging to other wallets/networks will also be removed');
    expect(summary).toContain('localStorage: 4');
    expect(summary).toContain('serviceWorker: 1');
    expect(summary).toContain('No active or ambiguous transaction blockers');

    await expect(
      executeFullLocalReset({ preview, confirmation: 'reset', env: ctx.env }),
    ).rejects.toThrow(FULL_RESET_CONFIRMATION_PHRASE);
    expect(localStorage.getItem(`${STELLAR_A}:sa`)).not.toBeNull();

    localStorage.setItem(`${STELLAR_A}:sa-new`, labelValue('sa-new', 'New'));
    await expect(
      executeFullLocalReset({
        preview,
        confirmation: FULL_RESET_CONFIRMATION_PHRASE,
        env: ctx.env,
      }),
    ).rejects.toBeInstanceOf(LocalDataResetStaleError);
    expect(localStorage.getItem(`${STELLAR_A}:sa-new`)).not.toBeNull();
    expect(localStorage.getItem(`${STELLAR_B}:sb`)).not.toBeNull();
  });

  it('confirmed full reset removes all app-owned records and leaves foreign data untouched', async () => {
    const ctx = createEnv();
    const { localStorage, sessionStorage, indexedDB, caches, serviceWorker } = ctx;

    localStorage.setItem(`${STELLAR_A}:sa`, labelValue('sa', 'A'));
    localStorage.setItem(`${STELLAR_B}:sb`, labelValue('sb', 'B'));
    localStorage.setItem(
      'wraith-contacts',
      JSON.stringify({ version: 1, data: [{ address: STELLAR_B, name: 'Bob', addedAt: 1 }] }),
    );
    localStorage.setItem(
      'wraith-name-auction-watchlist.vault',
      JSON.stringify({ version: 1, salt: 'salt', iv: 'iv', ciphertext: 'ct' }),
    );
    localStorage.setItem('wraith:passkey:credentialId', 'credential');
    localStorage.setItem('wraith-schedule-storage', zustand({ schedules: [{ id: 's1' }] }));
    localStorage.setItem('foreign-app-key', 'keep');

    sessionStorage.setItem(
      'wraith-send-draft:stellar:amount',
      JSON.stringify({ version: 1, data: '1' }),
    );
    sessionStorage.setItem('foreign-session', 'keep');

    indexedDB.put('wraith-stellar-notifications', 'viewing-keys', STELLAR_A, {
      publicKey: STELLAR_A,
      timestamp: 1,
    });
    indexedDB.put('wraith-scan-keys', 'sealed-keys', STELLAR_A, {
      publicKey: STELLAR_A,
      version: 1,
      iv: new Uint8Array([1]),
      ciphertext: new Uint8Array([2]),
      sealedAt: 1,
    });
    indexedDB.put('wraith-key-vault', 'entries', 'entry-1', { iv: 'iv', ciphertext: 'ct' });
    indexedDB.put('foreign-db', 'items', 'foreign-1', { keep: true });

    caches.put('wraith-precache-v3', ['https://app.test/']);
    caches.put('rpc-cache', ['https://rpc.test/']);
    caches.put('foreign-cache', ['https://other.test/']);
    serviceWorker.add({
      id: 'https://app.test/',
      scriptURL: 'https://app.test/app-sw.js',
      state: 'activated',
      owned: true,
    });
    serviceWorker.add({
      id: 'https://other.test/',
      scriptURL: 'https://other.test/other-sw.js',
      owned: false,
    });

    const scope = createLocalDataScope('stellar', 'testnet', STELLAR_A);
    const preview = await previewFullLocalReset(scope, ctx.env);
    expect(preview.totalItems).toBe(13);

    const result = await executeFullLocalReset({
      preview,
      confirmation: FULL_RESET_CONFIRMATION_PHRASE,
      env: ctx.env,
    });
    expect(result.deletedIds).toHaveLength(13);

    expect(localStorage.keys()).toEqual(['foreign-app-key']);
    expect(sessionStorage.keys()).toEqual(['foreign-session']);
    expect(indexedDB.snapshot().map((record) => record.database)).toEqual(['foreign-db']);
    expect(caches.names()).toEqual(['foreign-cache']);
    expect(serviceWorker.registrations.map((record) => record.id)).toEqual(['https://other.test/']);
    expect((await buildLocalDataInventory(scope, ctx.env)).items).toHaveLength(0);
  });
});
