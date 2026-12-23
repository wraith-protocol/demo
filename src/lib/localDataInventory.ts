import { isAppCache, isLegacyCache } from './swCache';
import { redactSecrets, redactValue } from './secretPatterns.mjs';
import { activeTransactionReason, transactionBlockReason } from './transactionActivity';

export const LOCAL_DATA_EXPORT_SCHEMA = 'wraith-local-data-export';
export const LOCAL_DATA_EXPORT_SCHEMA_VERSION = 1;
export const FULL_RESET_CONFIRMATION_PHRASE = 'RESET ALL LOCAL DATA';

export const INVENTORY_LAYERS = [
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'cacheStorage',
  'serviceWorker',
] as const;
export type InventoryLayer = (typeof INVENTORY_LAYERS)[number];

export const INVENTORY_CATEGORIES = [
  'contacts',
  'labels',
  'cursor',
  'notifications',
  'activity',
  'offlineIntents',
  'auctionData',
  'vaultMetadata',
  'serviceWorker',
  'appCaches',
  'preferences',
  'drafts',
  'security',
] as const;
export type InventoryCategory = (typeof INVENTORY_CATEGORIES)[number];

export const INVENTORY_CATEGORY_LABELS: Record<InventoryCategory, string> = {
  contacts: 'Contacts and recipient history',
  labels: 'Stealth address labels',
  cursor: 'Scanner cursors',
  notifications: 'Notifications',
  activity: 'Cached activity',
  offlineIntents: 'Offline intents and transaction submissions',
  auctionData: 'Auction watchlist and bid vault',
  vaultMetadata: 'Vault metadata and encrypted entries',
  serviceWorker: 'Service-worker storage',
  appCaches: 'Application caches',
  preferences: 'Preferences',
  drafts: 'Unsaved drafts',
  security: 'Security and passkey metadata',
};

export type InventoryChain = 'horizen' | 'stellar' | 'solana' | 'ckb';

export interface LocalDataScope {
  chain: InventoryChain;
  network: string;
  account: string;
  metaAddress?: string;
}

/**
 * Scope attached to an individual record. Fields that the persisted format
 * does not record (for example the network on a Stellar label) are omitted and
 * act as wildcards; everything present must match the active scope.
 */
export interface ItemScope {
  chain?: InventoryChain;
  network?: string;
  account?: string;
}

export type InventorySelector =
  | {
      layer: 'localStorage' | 'sessionStorage';
      key: string;
      mode: 'removeKey';
    }
  | {
      layer: 'localStorage' | 'sessionStorage';
      key: string;
      mode: 'removeEntry';
      collection: 'activity' | 'offlineQueue' | 'submissionOperation' | 'submissionDraft';
      entryKey: string;
    }
  | {
      layer: 'indexedDB';
      database: string;
      store: string;
      key: string;
    }
  | {
      layer: 'cacheStorage';
      cacheName: string;
    }
  | {
      layer: 'serviceWorker';
      registrationId: string;
    };

export interface InventoryItem {
  id: string;
  layer: InventoryLayer;
  category: InventoryCategory;
  key: string;
  label: string;
  scope: ItemScope | null;
  shared: boolean;
  owned: boolean;
  sensitive: boolean;
  exportable: boolean;
  malformed: boolean;
  unresolved: boolean;
  blockerReason?: string;
  summary: string;
  bytes?: number;
  /** Redacted, already-safe value for exportable items. Never populated for sensitive items. */
  value?: unknown;
  selector: InventorySelector;
}

export interface LocalDataInventory {
  scope: LocalDataScope;
  generatedAt: number;
  items: InventoryItem[];
  inScopeItems: InventoryItem[];
  sharedItems: InventoryItem[];
  blockers: InventoryItem[];
}

export interface InventoryStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface IndexedDbInventoryRecord {
  database: string;
  store: string;
  key: string;
  value: unknown;
}

export interface IndexedDbInventory {
  listRecords(): Promise<IndexedDbInventoryRecord[]>;
  deleteRecord(database: string, store: string, key: string): Promise<void>;
}

export interface CacheStorageInventoryRecord {
  name: string;
  entries?: string[];
}

export interface CacheStorageInventory {
  list(): Promise<CacheStorageInventoryRecord[]>;
  delete(name: string): Promise<void>;
}

export interface ServiceWorkerInventoryRecord {
  id: string;
  label?: string;
  scriptURL?: string;
  scope?: string;
  state?: string;
  hasPushSubscription?: boolean;
  owned?: boolean;
}

export interface ServiceWorkerInventory {
  list(): Promise<ServiceWorkerInventoryRecord[]>;
  remove(id: string): Promise<void>;
}

export interface InventoryEnvironment {
  localStorage: InventoryStorage | null;
  sessionStorage: InventoryStorage | null;
  indexedDB: IndexedDbInventory | null;
  caches: CacheStorageInventory | null;
  serviceWorker: ServiceWorkerInventory | null;
  runtimeBlockReason: () => string | null;
}

const SUBMISSION_KEY = 'wraith-submission-idempotency-v1';
const OFFLINE_QUEUE_KEY = 'wraith-offline-queue';
const ACTIVITY_KEY = 'wraith-activity-storage';
const NOTIFICATIONS_KEY = 'wraith-notifications-storage';
const SCHEDULE_KEY = 'wraith-schedule-storage';
const CONTACTS_KEY = 'wraith-contacts';
const NAME_HISTORY_KEY = 'wraith-name-history';
const SPLIT_TEMPLATES_KEY = 'wraith-split-templates';
const AUCTION_KEY = 'wraith-name-auction-watchlist';
const AUCTION_VAULT_KEY = 'wraith-name-auction-watchlist.vault';
const LABELS_PRIVACY_KEY = 'wraith:labels:privacy-warning-shown';
const CURSOR_PREFIX = 'wraith-stellar-scan-cursor:';
const VAULT_DEPOSITS_PREFIX = 'wraith:stellar-vault-deposits:v1:';
const RECIPIENT_VAULT_DEPOSITS_PREFIX = 'wraith:stellar-vault-recipient-deposits:';
const SEND_DRAFT_PREFIX = 'wraith-send-draft:';
const SECRET_FINDINGS_KEY = 'wraith-secret-findings';

const PREFERENCE_KEYS = new Set([
  'wraith:push-relay-url',
  'wraith:push-subscribed',
  'wraith-scanning-strategy',
  'wraith-scan-strategy',
  'wraith-theme',
  'wraith-tour-dismissed',
  'wraith-locale',
  'wraith-telemetry-consent',
  'wraith:pwa-install-dismissed',
]);

const APP_IDB_STORES: Record<string, Record<string, true>> = {
  'wraith-stellar-notifications': {
    'viewing-keys': true,
    'notification-events': true,
  },
  'wraith-scan-keys': {
    'sealed-keys': true,
    'wrapping-keys': true,
  },
  'wraith-key-vault': {
    entries: true,
    metadata: true,
  },
};

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeChain(value: unknown): InventoryChain | undefined {
  if (typeof value !== 'string') return undefined;
  switch (value.trim().toLowerCase()) {
    case 'horizen':
    case 'evm':
      return 'horizen';
    case 'stellar':
    case 'xlm':
      return 'stellar';
    case 'solana':
    case 'sol':
      return 'solana';
    case 'ckb':
      return 'ckb';
    default:
      return undefined;
  }
}

function parseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

function extractCollection(value: unknown, keys: string[]): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return null;
  if (Array.isArray(value.data)) return value.data;
  for (const key of keys) {
    if (Array.isArray(value[key])) return value[key] as unknown[];
  }
  if (isRecord(value.state)) {
    for (const key of keys) {
      if (Array.isArray(value.state[key])) return value.state[key] as unknown[];
    }
  }
  return null;
}

function listStorageKeys(storage: InventoryStorage): string[] {
  const keys: string[] = [];
  const length = storage.length;
  for (let index = 0; index < length; index++) {
    const key = storage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

function makeId(layer: InventoryLayer, category: InventoryCategory, key: string): string {
  return `${layer}:${category}:${key}`;
}

function idFor(
  layer: InventoryLayer,
  category: InventoryCategory,
  key: string,
  suffix?: string,
): string {
  return suffix ? `${makeId(layer, category, key)}::${suffix}` : makeId(layer, category, key);
}

function accountMatches(itemAccount: string | undefined, active: LocalDataScope): boolean {
  if (!itemAccount) return true;
  const candidate = itemAccount.toLowerCase();
  if (candidate === active.account.toLowerCase()) return true;
  return active.metaAddress ? candidate === active.metaAddress.toLowerCase() : false;
}

export function itemMatchesScope(item: InventoryItem, scope: LocalDataScope): boolean {
  if (item.shared || !item.scope) return false;
  if (item.scope.chain && item.scope.chain !== scope.chain) return false;
  if (item.scope.network && item.scope.network !== scope.network) return false;
  if (item.scope.account && !accountMatches(item.scope.account, scope)) return false;
  return true;
}

export function createLocalDataScope(
  chain: InventoryChain,
  network: string,
  account: string,
  metaAddress?: string,
): LocalDataScope {
  return { chain, network, account, ...(metaAddress ? { metaAddress } : {}) };
}

function scopeFields(scope: ItemScope | null): ItemScope | null {
  if (!scope) return null;
  return {
    ...(scope.chain ? { chain: scope.chain } : {}),
    ...(scope.network ? { network: scope.network } : {}),
    ...(scope.account ? { account: scope.account } : {}),
  };
}

function makeItem(
  params: Omit<InventoryItem, 'owned' | 'malformed' | 'unresolved' | 'shared'> & {
    malformed?: boolean;
    unresolved?: boolean;
    shared?: boolean;
  },
): InventoryItem {
  const shared = params.shared ?? params.scope === null;
  return {
    ...params,
    scope: scopeFields(params.scope),
    shared,
    owned: true,
    malformed: params.malformed ?? false,
    unresolved: params.unresolved ?? false,
  };
}

function safeRedact(value: unknown): unknown {
  return redactValue(value);
}

function bytesOf(raw: string | undefined): number {
  return raw?.length ?? 0;
}

function summarizeCount(label: string, value: unknown, keys: string[]): string {
  const collection = extractCollection(value, keys);
  if (collection) return `${label}: ${collection.length} item${collection.length === 1 ? '' : 's'}`;
  if (isRecord(value)) return `${label}: stored object`;
  if (Array.isArray(value)) return `${label}: ${value.length} items`;
  return `${label}: stored value`;
}

function wholeKeyItem(
  storageLayer: 'localStorage' | 'sessionStorage',
  key: string,
  category: InventoryCategory,
  label: string,
  raw: string,
  options: {
    scope?: ItemScope | null;
    shared?: boolean;
    sensitive?: boolean;
    exportable?: boolean;
    malformed?: boolean;
    unresolved?: boolean;
    blockerReason?: string;
    summary: string;
    value?: unknown;
  },
): InventoryItem {
  const scope = options.scope ?? null;
  return makeItem({
    id: idFor(storageLayer, category, key),
    layer: storageLayer,
    category,
    key,
    label,
    scope,
    shared: options.shared ?? scope === null,
    sensitive: options.sensitive ?? false,
    exportable: options.exportable ?? true,
    malformed: options.malformed ?? false,
    unresolved: options.unresolved ?? false,
    blockerReason: options.blockerReason,
    summary: options.summary,
    bytes: bytesOf(raw),
    value: options.value !== undefined ? safeRedact(options.value) : undefined,
    selector: { layer: storageLayer, key, mode: 'removeKey' },
  });
}

function malformedTxItem(
  layer: 'localStorage' | 'sessionStorage',
  key: string,
  category: InventoryCategory,
  label: string,
  raw: string,
  reason: string,
): InventoryItem {
  return wholeKeyItem(layer, key, category, label, raw, {
    shared: true,
    sensitive: true,
    exportable: false,
    malformed: true,
    unresolved: true,
    blockerReason: reason,
    summary: `${label}: malformed state requires explicit resolution`,
    value: undefined,
  });
}

function extractEntries(
  raw: string,
  keys: string[],
): { ok: true; value: unknown; entries: unknown[] } | { ok: false } {
  const parsed = parseJson(raw);
  if (!parsed.ok) return { ok: false };
  const entries = extractCollection(parsed.value, keys);
  if (!entries) return { ok: false };
  return { ok: true, value: parsed.value, entries };
}

function inspectSubmissionState(
  raw: string,
):
  | { ok: true; value: UnknownRecord; operations: UnknownRecord; drafts: UnknownRecord }
  | { ok: false } {
  const parsed = parseJson(raw);
  if (!parsed.ok || !isRecord(parsed.value)) return { ok: false };
  const value = parsed.value;
  if (!isRecord(value.operations) || !isRecord(value.drafts)) return { ok: false };
  return { ok: true, value, operations: value.operations, drafts: value.drafts };
}

function submissionScopeToItem(record: UnknownRecord): {
  scope: ItemScope | null;
  chain?: InventoryChain;
  network?: string;
  account?: string;
} {
  if (isRecord(record.scope)) {
    const chain = normalizeChain(record.scope.chain);
    const network = typeof record.scope.network === 'string' ? record.scope.network : undefined;
    const account = typeof record.scope.account === 'string' ? record.scope.account : undefined;
    if (chain && network && account)
      return { scope: { chain, network, account }, chain, network, account };
    if (chain || account) {
      const partial: ItemScope = {
        ...(chain ? { chain } : {}),
        ...(network ? { network } : {}),
        ...(account ? { account } : {}),
      };
      return { scope: partial, chain, network, account };
    }
  }
  if (isRecord(record.identity)) {
    const identity = record.identity;
    if (
      identity.kind === 'evm' &&
      typeof identity.chainId === 'number' &&
      typeof identity.from === 'string'
    ) {
      const network = String(identity.chainId);
      return {
        scope: { chain: 'horizen', network, account: identity.from },
        chain: 'horizen',
        network,
        account: identity.from,
      };
    }
    if (
      identity.kind === 'solana' &&
      typeof identity.cluster === 'string' &&
      typeof identity.from === 'string'
    ) {
      return {
        scope: { chain: 'solana', network: identity.cluster, account: identity.from },
        chain: 'solana',
        network: identity.cluster,
        account: identity.from,
      };
    }
    if (
      identity.kind === 'ckb' &&
      typeof identity.network === 'string' &&
      typeof identity.from === 'string'
    ) {
      return {
        scope: { chain: 'ckb', network: identity.network, account: identity.from },
        chain: 'ckb',
        network: identity.network,
        account: identity.from,
      };
    }
  }
  const chain = normalizeChain(record.chain);
  if (chain) return { scope: { chain }, chain };
  return { scope: null };
}

function submissionRecordIsUnresolved(record: UnknownRecord): boolean {
  const status = record.status;
  if (status === 'submitting' || status === 'submitted') return true;
  const hasEnvelope = typeof record.signedEnvelope === 'string' && record.signedEnvelope.length > 0;
  return hasEnvelope && status !== 'confirmed' && status !== 'failed' && status !== 'prepared';
}

function collectSubmissionItems(raw: string): InventoryItem[] {
  const state = inspectSubmissionState(raw);
  if (!state.ok) {
    return [
      malformedTxItem(
        'localStorage',
        SUBMISSION_KEY,
        'offlineIntents',
        'Transaction submission state',
        raw,
        'Malformed transaction submission state must be explicitly resolved before deletion.',
      ),
    ];
  }

  const items: InventoryItem[] = [];
  const scopeByOperation = new Map<string, ItemScope | null>();

  for (const [operationId, candidate] of Object.entries(state.operations)) {
    if (!isRecord(candidate) || candidate.operationId !== operationId) {
      items.push(
        makeItem({
          id: idFor('localStorage', 'offlineIntents', SUBMISSION_KEY, `operation:${operationId}`),
          layer: 'localStorage',
          category: 'offlineIntents',
          key: SUBMISSION_KEY,
          label: 'Transaction submission operation',
          scope: null,
          shared: true,
          sensitive: true,
          exportable: false,
          malformed: true,
          unresolved: true,
          blockerReason: `Malformed submission operation ${operationId} must be explicitly resolved before deletion.`,
          summary: `Malformed submission operation: ${operationId}`,
          bytes: bytesOf(JSON.stringify(candidate)),
          selector: {
            layer: 'localStorage',
            key: SUBMISSION_KEY,
            mode: 'removeEntry',
            collection: 'submissionOperation',
            entryKey: operationId,
          },
        }),
      );
      continue;
    }

    const mapped = submissionScopeToItem(candidate);
    scopeByOperation.set(operationId, mapped.scope);
    const unresolved = submissionRecordIsUnresolved(candidate);
    const status = typeof candidate.status === 'string' ? candidate.status : 'unknown';
    const scopeText = [mapped.chain, mapped.network].filter(Boolean).join(' ');
    const summary = `${status} submission${scopeText ? ` (${scopeText})` : ''}`;
    items.push(
      makeItem({
        id: idFor('localStorage', 'offlineIntents', SUBMISSION_KEY, `operation:${operationId}`),
        layer: 'localStorage',
        category: 'offlineIntents',
        key: SUBMISSION_KEY,
        label: 'Transaction submission operation',
        scope: mapped.scope,
        shared: mapped.scope === null,
        sensitive: true,
        exportable: false,
        unresolved,
        blockerReason: unresolved
          ? `Transaction submission is ${status}; review it in an explorer or explicitly discard it before deletion.`
          : undefined,
        summary,
        bytes: bytesOf(JSON.stringify(candidate)),
        selector: {
          layer: 'localStorage',
          key: SUBMISSION_KEY,
          mode: 'removeEntry',
          collection: 'submissionOperation',
          entryKey: operationId,
        },
      }),
    );
  }

  for (const [draftKey, operationId] of Object.entries(state.drafts)) {
    if (typeof operationId !== 'string' || operationId.length === 0) {
      items.push(
        makeItem({
          id: idFor('localStorage', 'offlineIntents', SUBMISSION_KEY, `draft:${draftKey}`),
          layer: 'localStorage',
          category: 'offlineIntents',
          key: SUBMISSION_KEY,
          label: 'Transaction draft reference',
          scope: null,
          shared: true,
          sensitive: true,
          exportable: false,
          malformed: true,
          unresolved: true,
          blockerReason:
            'Malformed transaction draft reference must be explicitly resolved before deletion.',
          summary: `Malformed draft reference: ${draftKey}`,
          bytes: bytesOf(JSON.stringify(operationId)),
          selector: {
            layer: 'localStorage',
            key: SUBMISSION_KEY,
            mode: 'removeEntry',
            collection: 'submissionDraft',
            entryKey: draftKey,
          },
        }),
      );
      continue;
    }
    items.push(
      makeItem({
        id: idFor('localStorage', 'offlineIntents', SUBMISSION_KEY, `draft:${draftKey}`),
        layer: 'localStorage',
        category: 'offlineIntents',
        key: SUBMISSION_KEY,
        label: 'Transaction draft reference',
        scope: scopeByOperation.get(operationId) ?? null,
        shared: (scopeByOperation.get(operationId) ?? null) === null,
        sensitive: false,
        exportable: true,
        summary: `Draft reference to operation ${operationId.slice(0, 8)}${operationId.length > 8 ? '…' : ''}`,
        bytes: bytesOf(JSON.stringify(operationId)),
        value: safeRedact({ draftKey, operationId }),
        selector: {
          layer: 'localStorage',
          key: SUBMISSION_KEY,
          mode: 'removeEntry',
          collection: 'submissionDraft',
          entryKey: draftKey,
        },
      }),
    );
  }

  if (items.length === 0) {
    return [
      wholeKeyItem(
        'localStorage',
        SUBMISSION_KEY,
        'offlineIntents',
        'Transaction submission state',
        raw,
        {
          shared: true,
          sensitive: true,
          exportable: false,
          summary: 'Submission state: empty',
          value: undefined,
        },
      ),
    ];
  }
  return items;
}

function offlineEntryIsBlocker(kind: string, status: string): boolean {
  if (status === 'syncing' || status === 'needs-review' || status === 'conflict') return true;
  return kind === 'signed-submit' && status === 'queued';
}

function collectOfflineQueueItems(raw: string, submissionRaw: string | null): InventoryItem[] {
  const state = extractEntries(raw, []);
  if (!state.ok) {
    return [
      malformedTxItem(
        'localStorage',
        OFFLINE_QUEUE_KEY,
        'offlineIntents',
        'Offline queue',
        raw,
        'Malformed offline queue state must be explicitly resolved before deletion.',
      ),
    ];
  }

  if (state.entries.length === 0) {
    return [
      wholeKeyItem('localStorage', OFFLINE_QUEUE_KEY, 'offlineIntents', 'Offline queue', raw, {
        shared: true,
        sensitive: false,
        exportable: true,
        summary: 'Offline queue: empty',
        value: [],
      }),
    ];
  }

  const submissionState = submissionRaw ? inspectSubmissionState(submissionRaw) : null;
  const submissionScopes = new Map<string, ItemScope | null>();
  if (submissionState && submissionState.ok) {
    for (const [operationId, record] of Object.entries(submissionState.operations)) {
      if (isRecord(record)) {
        submissionScopes.set(operationId, submissionScopeToItem(record).scope);
      }
    }
  }

  const items: InventoryItem[] = [];
  for (const candidate of state.entries) {
    if (
      !isRecord(candidate) ||
      typeof candidate.id !== 'string' ||
      typeof candidate.kind !== 'string'
    ) {
      return [
        malformedTxItem(
          'localStorage',
          OFFLINE_QUEUE_KEY,
          'offlineIntents',
          'Offline queue',
          raw,
          'Malformed offline queue entry must be explicitly resolved before deletion.',
        ),
      ];
    }
    const id = candidate.id;
    const kind = candidate.kind;
    const status = typeof candidate.status === 'string' ? candidate.status : 'unknown';
    const payload: UnknownRecord = isRecord(candidate.payload) ? candidate.payload : {};
    const operationId = typeof payload.operationId === 'string' ? payload.operationId : undefined;
    const chain = normalizeChain(payload.chain);
    const linkedScope = operationId ? submissionScopes.get(operationId) : undefined;
    const scope: ItemScope | null = linkedScope ?? (chain ? { chain } : null);
    const unresolved = offlineEntryIsBlocker(kind, status);
    const isSigned = kind === 'signed-submit';
    const summary = `${kind} ${status}`;
    items.push(
      makeItem({
        id: idFor('localStorage', 'offlineIntents', OFFLINE_QUEUE_KEY, `entry:${id}`),
        layer: 'localStorage',
        category: 'offlineIntents',
        key: OFFLINE_QUEUE_KEY,
        label: 'Offline queue entry',
        scope,
        shared: scope === null,
        sensitive: isSigned,
        exportable: !isSigned,
        unresolved,
        blockerReason: unresolved
          ? isSigned
            ? 'A held signed transaction envelope requires explicit broadcast or discard before deletion.'
            : `Offline queue entry is ${status} and requires explicit resolution before deletion.`
          : undefined,
        summary,
        bytes: bytesOf(JSON.stringify(candidate)),
        value: isSigned ? undefined : safeRedact(payload),
        selector: {
          layer: 'localStorage',
          key: OFFLINE_QUEUE_KEY,
          mode: 'removeEntry',
          collection: 'offlineQueue',
          entryKey: id,
        },
      }),
    );
  }
  return items;
}

function collectActivityItems(raw: string): InventoryItem[] {
  const state = extractEntries(raw, ['entries']);
  if (!state.ok) {
    return [
      wholeKeyItem('localStorage', ACTIVITY_KEY, 'activity', 'Cached activity', raw, {
        shared: true,
        sensitive: false,
        exportable: false,
        malformed: true,
        summary: 'Cached activity: malformed state',
      }),
    ];
  }
  const entries = state.entries;
  if (entries.length === 0) {
    return [
      wholeKeyItem('localStorage', ACTIVITY_KEY, 'activity', 'Cached activity', raw, {
        shared: true,
        sensitive: false,
        exportable: true,
        summary: 'Cached activity: empty',
        value: [],
      }),
    ];
  }
  if (entries.some((candidate) => !isRecord(candidate) || typeof candidate.id !== 'string')) {
    return [
      wholeKeyItem('localStorage', ACTIVITY_KEY, 'activity', 'Cached activity', raw, {
        shared: true,
        sensitive: false,
        exportable: false,
        malformed: true,
        summary: 'Cached activity: malformed entry',
      }),
    ];
  }
  const items: InventoryItem[] = [];
  for (const [index, candidate] of entries.entries()) {
    if (!isRecord(candidate) || typeof candidate.id !== 'string') continue;
    const chain = normalizeChain(candidate.chain);
    const wallet = typeof candidate.wallet === 'string' ? candidate.wallet : undefined;
    const scope: ItemScope | null =
      chain || wallet
        ? { ...(chain ? { chain } : {}), ...(wallet ? { account: wallet } : {}) }
        : null;
    items.push(
      makeItem({
        id: idFor('localStorage', 'activity', ACTIVITY_KEY, `entry:${candidate.id}:${index}`),
        layer: 'localStorage',
        category: 'activity',
        key: ACTIVITY_KEY,
        label: 'Cached activity entry',
        scope,
        shared: scope === null,
        sensitive: false,
        exportable: true,
        summary:
          `${typeof candidate.kind === 'string' ? candidate.kind : 'activity'} ${typeof candidate.status === 'string' ? candidate.status : ''}`.trim(),
        bytes: bytesOf(JSON.stringify(candidate)),
        value: safeRedact(candidate),
        selector: {
          layer: 'localStorage',
          key: ACTIVITY_KEY,
          mode: 'removeEntry',
          collection: 'activity',
          entryKey: candidate.id,
        },
      }),
    );
  }
  return items;
}

function collectLocalStorageItems(storage: InventoryStorage): InventoryItem[] {
  const items: InventoryItem[] = [];
  const keys = listStorageKeys(storage);

  // Submission state is read first so queue entries can inherit its scope.
  const submissionRaw = storage.getItem(SUBMISSION_KEY);

  for (const key of keys) {
    const raw = storage.getItem(key);
    if (raw === null) continue;

    if (key === SUBMISSION_KEY) {
      items.push(...collectSubmissionItems(raw));
      continue;
    }
    if (key === OFFLINE_QUEUE_KEY) {
      items.push(...collectOfflineQueueItems(raw, submissionRaw));
      continue;
    }
    if (key === ACTIVITY_KEY) {
      items.push(...collectActivityItems(raw));
      continue;
    }
    if (key === NOTIFICATIONS_KEY) {
      const parsed = parseJson(raw);
      const value = parsed.ok ? parsed.value : undefined;
      const collection = parsed.ok ? extractCollection(value, ['notifications']) : null;
      const malformed = !parsed.ok || collection === null;
      items.push(
        wholeKeyItem('localStorage', key, 'notifications', 'Notifications', raw, {
          shared: true,
          sensitive: false,
          exportable: !malformed,
          malformed,
          summary: collection
            ? `Notifications: ${collection.length} stored`
            : 'Notifications: malformed state',
          value: malformed ? undefined : safeRedact(collection),
        }),
      );
      continue;
    }
    if (key === SCHEDULE_KEY) {
      const parsed = parseJson(raw);
      const value = parsed.ok ? parsed.value : undefined;
      const collection = parsed.ok ? extractCollection(value, ['schedules']) : null;
      const malformed = !parsed.ok || collection === null;
      items.push(
        wholeKeyItem('localStorage', key, 'offlineIntents', 'Recurring schedules', raw, {
          shared: true,
          sensitive: false,
          exportable: !malformed,
          malformed,
          summary: collection
            ? `Schedules: ${collection.length} stored`
            : 'Schedules: malformed state',
          value: malformed ? undefined : safeRedact(collection),
        }),
      );
      continue;
    }
    if (key === CONTACTS_KEY || key === NAME_HISTORY_KEY) {
      const parsed = parseJson(raw);
      const value = parsed.ok ? parsed.value : undefined;
      const collection = parsed.ok ? extractCollection(value, []) : null;
      const malformed = !parsed.ok || collection === null;
      items.push(
        wholeKeyItem(
          'localStorage',
          key,
          'contacts',
          key === CONTACTS_KEY ? 'Contacts' : 'Recipient name history',
          raw,
          {
            shared: true,
            sensitive: false,
            exportable: !malformed,
            malformed,
            summary: malformed
              ? 'Contacts: malformed state'
              : summarizeCount(key === CONTACTS_KEY ? 'Contacts' : 'Name history', value, []),
            value: malformed ? undefined : safeRedact(collection),
          },
        ),
      );
      continue;
    }
    if (key === SPLIT_TEMPLATES_KEY) {
      const parsed = parseJson(raw);
      const value = parsed.ok ? parsed.value : undefined;
      const collection = parsed.ok ? extractCollection(value, ['templates']) : null;
      const malformed = !parsed.ok || collection === null;
      items.push(
        wholeKeyItem('localStorage', key, 'drafts', 'Split payment templates', raw, {
          shared: true,
          sensitive: false,
          exportable: !malformed,
          malformed,
          summary: collection
            ? `Split templates: ${collection.length} stored`
            : 'Split templates: malformed state',
          value: malformed ? undefined : safeRedact(collection),
        }),
      );
      continue;
    }
    if (key === AUCTION_KEY || key === AUCTION_VAULT_KEY) {
      const parsed = parseJson(raw);
      let summary = 'Auction data: unreadable';
      if (parsed.ok && isRecord(parsed.value)) {
        const value = parsed.value;
        if (typeof value.version === 'number' && value.version >= 1 && !('state' in value)) {
          summary = 'Auction watchlist: encrypted bid vault present';
        } else if (isRecord(value.state)) {
          const bids = isRecord(value.state.bids) ? Object.keys(value.state.bids).length : 0;
          const watched = Array.isArray(value.state.watchedAuctions)
            ? value.state.watchedAuctions.length
            : 0;
          summary = `Auction watchlist: ${watched} watched, ${bids} bid records (not exported)`;
        } else {
          summary = 'Auction watchlist: encrypted recovery data present';
        }
      }
      items.push(
        wholeKeyItem('localStorage', key, 'auctionData', 'Auction watchlist vault', raw, {
          shared: true,
          sensitive: true,
          exportable: false,
          malformed: !parsed.ok,
          summary,
          value: undefined,
        }),
      );
      continue;
    }
    if (key === LABELS_PRIVACY_KEY) {
      items.push(
        wholeKeyItem('localStorage', key, 'labels', 'Label privacy notice', raw, {
          shared: true,
          sensitive: false,
          exportable: true,
          summary: 'Label privacy warning preference',
          value: safeRedact(raw),
        }),
      );
      continue;
    }
    if (key.startsWith(CURSOR_PREFIX)) {
      const wallet = key.slice(CURSOR_PREFIX.length);
      const ledger = Number(raw);
      const valid = Number.isSafeInteger(ledger) && ledger > 0;
      items.push(
        wholeKeyItem('localStorage', key, 'cursor', 'Stellar scan cursor', raw, {
          scope: { chain: 'stellar', account: wallet },
          shared: false,
          sensitive: false,
          exportable: true,
          malformed: !valid,
          summary: valid ? `Scanner cursor at ledger ${ledger}` : 'Scanner cursor: malformed value',
          value: valid ? ledger : undefined,
        }),
      );
      continue;
    }
    if (key.startsWith(VAULT_DEPOSITS_PREFIX)) {
      const sender = key.slice(VAULT_DEPOSITS_PREFIX.length);
      const parsed = parseJson(raw);
      const rows = parsed.ok && Array.isArray(parsed.value) ? parsed.value : null;
      const malformed = rows === null;
      items.push(
        wholeKeyItem('localStorage', key, 'vaultMetadata', 'Vault deposit metadata', raw, {
          scope: { chain: 'stellar', account: sender },
          shared: false,
          sensitive: false,
          exportable: !malformed,
          malformed,
          summary: rows
            ? `Vault deposits: ${rows.length} stored`
            : 'Vault deposits: malformed state',
          value: malformed ? undefined : safeRedact(rows),
        }),
      );
      continue;
    }
    if (key.startsWith(RECIPIENT_VAULT_DEPOSITS_PREFIX)) {
      const parts = key.split(':');
      const source = parts[parts.length - 1] || undefined;
      const parsed = parseJson(raw);
      const value = parsed.ok ? parsed.value : undefined;
      const rows = parsed.ok ? extractCollection(value, []) : null;
      const malformed = rows === null;
      items.push(
        wholeKeyItem(
          'localStorage',
          key,
          'vaultMetadata',
          'Recipient vault deposit metadata',
          raw,
          {
            scope: source ? { chain: 'stellar', account: source } : null,
            shared: !source,
            sensitive: false,
            exportable: !malformed,
            malformed,
            summary: rows
              ? `Recipient vault deposits: ${rows.length} stored`
              : 'Recipient vault deposits: malformed state',
            value: malformed ? undefined : safeRedact(rows),
          },
        ),
      );
      continue;
    }
    if (key === 'wraith:stellar:pubkey') {
      const account = raw.trim();
      items.push(
        wholeKeyItem('localStorage', key, 'preferences', 'Saved Stellar account', raw, {
          scope: account ? { chain: 'stellar', account } : { chain: 'stellar' },
          shared: false,
          sensitive: false,
          exportable: true,
          summary: 'Saved Stellar public key',
          value: safeRedact(raw),
        }),
      );
      continue;
    }
    if (
      key === 'wraith:stellar:wallet' ||
      key === 'wraith:stellar:network' ||
      key === 'wraith:stellar:notifications-opt-in'
    ) {
      items.push(
        wholeKeyItem('localStorage', key, 'preferences', 'Stellar preference', raw, {
          shared: true,
          sensitive: false,
          exportable: true,
          summary: `Stellar preference (${key.split(':').pop()})`,
          value: safeRedact(raw),
        }),
      );
      continue;
    }
    if (PREFERENCE_KEYS.has(key)) {
      const parsed = parseJson(raw);
      items.push(
        wholeKeyItem('localStorage', key, 'preferences', 'Application preference', raw, {
          shared: true,
          sensitive: false,
          exportable: true,
          summary: `Preference: ${key}`,
          value: safeRedact(parsed.ok ? parsed.value : raw),
        }),
      );
      continue;
    }
    if (key.startsWith('wraith:passkey:')) {
      items.push(
        wholeKeyItem('localStorage', key, 'security', 'Passkey metadata', raw, {
          shared: true,
          sensitive: true,
          exportable: false,
          summary: `Passkey record: ${key.slice('wraith:passkey:'.length)}`,
          value: undefined,
        }),
      );
      continue;
    }

    // Stealth labels are stored as `${walletAddress}:${stealthAddress}` JSON records.
    if (!key.startsWith('wraith') && !key.startsWith('wraith-') && key.includes(':')) {
      const parsed = parseJson(raw);
      if (
        parsed.ok &&
        isRecord(parsed.value) &&
        typeof parsed.value.stealthAddress === 'string' &&
        typeof parsed.value.label === 'string' &&
        Array.isArray(parsed.value.tags) &&
        key.endsWith(`:${parsed.value.stealthAddress}`)
      ) {
        const wallet = key.slice(0, key.length - parsed.value.stealthAddress.length - 1);
        if (!wallet) continue;
        const tags = parsed.value.tags;
        items.push(
          wholeKeyItem('localStorage', key, 'labels', 'Stealth address label', raw, {
            scope: { account: wallet },
            shared: false,
            sensitive: false,
            exportable: true,
            summary: `Label entry (${tags.length} tag${tags.length === 1 ? '' : 's'})`,
            value: safeRedact(parsed.value),
          }),
        );
      }
      continue;
    }

    // Unknown application keys are preserved; only documented app data is inventoried.
  }

  return items;
}

function collectSessionStorageItems(storage: InventoryStorage): InventoryItem[] {
  const items: InventoryItem[] = [];
  for (const key of listStorageKeys(storage)) {
    const raw = storage.getItem(key);
    if (raw === null) continue;
    if (key.startsWith(SEND_DRAFT_PREFIX)) {
      const parsed = parseJson(raw);
      const malformed = !parsed.ok || !isRecord(parsed.value);
      items.push(
        wholeKeyItem('sessionStorage', key, 'drafts', 'Unsaved send draft', raw, {
          shared: true,
          sensitive: false,
          exportable: !malformed,
          malformed,
          summary: malformed ? 'Send draft: malformed state' : 'Send draft: unsaved form values',
          value: malformed ? undefined : safeRedact(parsed.value),
        }),
      );
      continue;
    }
    if (key === SECRET_FINDINGS_KEY) {
      const parsed = parseJson(raw);
      const count = parsed.ok && Array.isArray(parsed.value) ? parsed.value.length : null;
      items.push(
        wholeKeyItem('sessionStorage', key, 'security', 'Secret scan findings', raw, {
          shared: true,
          sensitive: true,
          exportable: false,
          summary:
            count === null
              ? 'Secret findings: malformed state'
              : `Secret findings: ${count} captured`,
          value: undefined,
        }),
      );
    }
  }
  return items;
}

function collectIndexedDbItems(records: IndexedDbInventoryRecord[]): InventoryItem[] {
  const items: InventoryItem[] = [];
  for (const record of records) {
    const stores = APP_IDB_STORES[record.database];
    if (!stores || !stores[record.store]) continue;
    const value: UnknownRecord = isRecord(record.value) ? record.value : {};
    const account =
      typeof value.publicKey === 'string'
        ? value.publicKey
        : record.store === 'wrapping-keys'
          ? record.key
          : undefined;
    const scope: ItemScope | null = account ? { chain: 'stellar', account } : null;
    const base = {
      id: idFor('indexedDB', 'serviceWorker', `${record.database}/${record.store}/${record.key}`),
      layer: 'indexedDB' as const,
      category: 'vaultMetadata' as InventoryCategory,
      key: `${record.database}/${record.store}/${record.key}`,
      selector: {
        layer: 'indexedDB' as const,
        database: record.database,
        store: record.store,
        key: record.key,
      },
    };

    if (record.database === 'wraith-key-vault') {
      items.push(
        makeItem({
          ...base,
          category: 'vaultMetadata',
          label: record.store === 'entries' ? 'Encrypted vault entry' : 'Encrypted vault metadata',
          scope: null,
          shared: true,
          sensitive: true,
          exportable: false,
          summary:
            record.store === 'entries'
              ? 'Encrypted vault entry (ciphertext withheld)'
              : 'Encrypted vault metadata (salt/verifier withheld)',
          bytes: bytesOf(JSON.stringify(record.value ?? '')),
        }),
      );
      continue;
    }

    if (
      record.database === 'wraith-stellar-notifications' &&
      record.store === 'notification-events'
    ) {
      items.push(
        makeItem({
          ...base,
          category: 'serviceWorker',
          label: 'Service-worker notification event',
          scope: null,
          shared: true,
          sensitive: false,
          exportable: true,
          summary: 'Notification dedupe record',
          bytes: bytesOf(JSON.stringify(record.value ?? '')),
          value: safeRedact(record.value),
        }),
      );
      continue;
    }

    if (record.database === 'wraith-stellar-notifications' && record.store === 'viewing-keys') {
      const lastScanned = value.lastScannedLedger;
      items.push(
        makeItem({
          ...base,
          category: 'serviceWorker',
          label: 'Stellar notification viewing key record',
          scope: scope ?? { chain: 'stellar' },
          shared: false,
          sensitive: true,
          exportable: false,
          summary:
            typeof lastScanned === 'number'
              ? `Viewing key record (last scanned ledger ${lastScanned})`
              : 'Viewing key record',
          bytes: bytesOf(JSON.stringify(record.value ?? '')),
        }),
      );
      continue;
    }

    if (record.database === 'wraith-scan-keys' && record.store === 'sealed-keys') {
      items.push(
        makeItem({
          ...base,
          category: 'serviceWorker',
          label: 'Sealed scan key record',
          scope: scope ?? { chain: 'stellar' },
          shared: false,
          sensitive: true,
          exportable: false,
          summary: 'Sealed viewing-key material (ciphertext withheld)',
          bytes: bytesOf(JSON.stringify(record.value ?? '')),
        }),
      );
      continue;
    }

    if (record.database === 'wraith-scan-keys' && record.store === 'wrapping-keys') {
      items.push(
        makeItem({
          ...base,
          category: 'serviceWorker',
          label: 'Scan key wrapping record',
          scope: scope ?? { chain: 'stellar' },
          shared: false,
          sensitive: true,
          exportable: false,
          summary: 'Non-extractable scan-key wrapping key',
          bytes: bytesOf(JSON.stringify(record.value ?? '')),
        }),
      );
    }
  }
  return items;
}

function collectCacheItems(records: CacheStorageInventoryRecord[]): InventoryItem[] {
  const items: InventoryItem[] = [];
  for (const record of records) {
    if (!isAppCache(record.name) && !isLegacyCache(record.name)) continue;
    const entries = record.entries ?? [];
    items.push(
      makeItem({
        id: idFor('cacheStorage', 'appCaches', record.name),
        layer: 'cacheStorage',
        category: 'appCaches',
        key: record.name,
        label: 'Application cache',
        scope: null,
        shared: true,
        sensitive: false,
        exportable: true,
        summary: `Cache storage (${entries.length} cached request${entries.length === 1 ? '' : 's'})`,
        bytes: bytesOf(entries.join('\n')),
        value: safeRedact({ name: record.name, entries }),
        selector: { layer: 'cacheStorage', cacheName: record.name },
      }),
    );
  }
  return items;
}

function isAppServiceWorkerRecord(record: ServiceWorkerInventoryRecord): boolean {
  if (record.owned === false) return false;
  if (record.owned === true) return true;
  if (!record.scriptURL) return true;
  return /(?:^|\/)app-sw\.js(?:\?|$)/.test(record.scriptURL);
}

function collectServiceWorkerItems(records: ServiceWorkerInventoryRecord[]): InventoryItem[] {
  const items: InventoryItem[] = [];
  for (const record of records) {
    if (!isAppServiceWorkerRecord(record)) continue;
    items.push(
      makeItem({
        id: idFor('serviceWorker', 'serviceWorker', record.id),
        layer: 'serviceWorker',
        category: 'serviceWorker',
        key: record.id,
        label: 'Application service worker registration',
        scope: null,
        shared: true,
        sensitive: false,
        exportable: true,
        summary: `Service worker${record.state ? ` (${record.state})` : ''}${
          record.hasPushSubscription ? ' with push subscription' : ''
        }`,
        value: safeRedact({
          id: record.id,
          scope: record.scope,
          state: record.state,
          hasPushSubscription: record.hasPushSubscription ?? false,
        }),
        selector: { layer: 'serviceWorker', registrationId: record.id },
      }),
    );
  }
  return items;
}

async function collectAllItems(env: InventoryEnvironment): Promise<InventoryItem[]> {
  const items: InventoryItem[] = [];
  if (env.localStorage) {
    items.push(...collectLocalStorageItems(env.localStorage));
  }
  if (env.sessionStorage) {
    items.push(...collectSessionStorageItems(env.sessionStorage));
  }
  if (env.indexedDB) {
    try {
      const records = await env.indexedDB.listRecords();
      items.push(...collectIndexedDbItems(records));
    } catch {
      // Unavailable storage layers are reported as absent rather than aborting the inventory.
    }
  }
  if (env.caches) {
    try {
      const records = await env.caches.list();
      items.push(...collectCacheItems(records));
    } catch {
      // Cache storage may be blocked in private browsing contexts.
    }
  }
  if (env.serviceWorker) {
    try {
      const records = await env.serviceWorker.list();
      items.push(...collectServiceWorkerItems(records));
    } catch {
      // Service worker inspection is best-effort.
    }
  }
  return items;
}

function emptyCounts<T extends string>(values: readonly T[]): Record<T, number> {
  const result = {} as Record<T, number>;
  for (const value of values) result[value] = 0;
  return result;
}

function countBy<T extends string>(
  items: InventoryItem[],
  values: readonly T[],
  pick: (item: InventoryItem) => T,
): Record<T, number> {
  const counts = emptyCounts(values);
  for (const item of items) counts[pick(item)] += 1;
  return counts;
}

export async function buildLocalDataInventory(
  scope: LocalDataScope,
  envInput?: Partial<InventoryEnvironment>,
): Promise<LocalDataInventory> {
  const env = resolveInventoryEnvironment(envInput);
  const items = await collectAllItems(env);
  const sharedItems = items.filter((item) => item.shared || !item.scope);
  const inScopeItems = items.filter((item) => itemMatchesScope(item, scope));
  const blockers = items.filter((item) => item.unresolved);
  return {
    scope,
    generatedAt: Date.now(),
    items,
    inScopeItems,
    sharedItems,
    blockers,
  };
}

function sanitizeExportValue(value: unknown): unknown {
  const redacted = redactValue(value);
  const walk = (candidate: unknown): unknown => {
    if (typeof candidate === 'string') return redactSecrets(candidate);
    if (Array.isArray(candidate)) return candidate.map(walk);
    if (isRecord(candidate)) {
      const out: UnknownRecord = {};
      for (const [key, item] of Object.entries(candidate)) {
        if (
          /^(?:signedEnvelope|signedXdr|signedTx|ciphertext|iv|sealed|sealedKey|viewingKey|viewingScalar|spendingKey|spendingScalar|privateKey|secretKey|secretScalar|passphrase|password|credentialId|aesKey|wrappedKey|encryptedBids|vault|salt|verifierCiphertext|verifierIv)$/i.test(
            key,
          )
        ) {
          out[key] = '[OMITTED]';
        } else {
          out[key] = walk(item);
        }
      }
      return out;
    }
    return candidate;
  };
  return walk(redacted);
}

export interface LocalDataExportItem {
  id: string;
  layer: InventoryLayer;
  category: InventoryCategory;
  key: string;
  label: string;
  scope: ItemScope | null;
  shared: boolean;
  sensitive: boolean;
  redacted: boolean;
  summary: string;
  bytes?: number;
  value?: unknown;
}

export interface LocalDataExportDocument {
  schema: typeof LOCAL_DATA_EXPORT_SCHEMA;
  version: typeof LOCAL_DATA_EXPORT_SCHEMA_VERSION;
  exportedAt: string;
  scope: LocalDataScope;
  includedCategories: InventoryCategory[];
  excludedCategories: Array<{ category: InventoryCategory; reason: string }>;
  disclosure: {
    layers: InventoryLayer[];
    itemCount: number;
    redactedItemCount: number;
    omittedItemCount: number;
    note: string;
  };
  items: LocalDataExportItem[];
}

export interface BuildLocalDataExportOptions {
  scope: LocalDataScope;
  selectedIds?: string[];
  categories?: InventoryCategory[];
  env?: Partial<InventoryEnvironment>;
}

function isExportableItem(item: InventoryItem): boolean {
  return item.exportable && !item.sensitive && !item.malformed && !item.unresolved;
}

export async function buildLocalDataExport(
  options: BuildLocalDataExportOptions,
): Promise<LocalDataExportDocument> {
  const env = resolveInventoryEnvironment(options.env);
  const allItems = await collectAllItems(env);
  const visible = allItems.filter((item) => item.shared || itemMatchesScope(item, options.scope));
  const selected = options.selectedIds
    ? visible.filter((item) => options.selectedIds!.includes(item.id))
    : visible;

  if (options.selectedIds) {
    for (const id of options.selectedIds) {
      const item = allItems.find((candidate) => candidate.id === id);
      if (!item) throw new Error(`Unknown local data item: ${id}`);
      if (!item.shared && !itemMatchesScope(item, options.scope)) {
        throw new InventoryScopeError('That item belongs to another wallet or network.');
      }
    }
  }

  const categoryFilter = options.categories ? new Set(options.categories) : null;
  const chosen = categoryFilter
    ? selected.filter((item) => categoryFilter.has(item.category))
    : selected;

  const includedCategories = INVENTORY_CATEGORIES.filter((category) =>
    chosen.some((item) => item.category === category && isExportableItem(item)),
  );
  const excludedCategories = INVENTORY_CATEGORIES.filter(
    (category) => !includedCategories.includes(category),
  ).map((category) => ({
    category,
    reason: chosen.some((item) => item.category === category)
      ? 'All records in this category are sensitive, encrypted, or otherwise withheld from ordinary exports.'
      : 'No selected records in this category.',
  }));

  const items: LocalDataExportItem[] = chosen.map((item) => {
    const exportable = isExportableItem(item);
    return {
      id: item.id,
      layer: item.layer,
      category: item.category,
      key: item.key,
      label: item.label,
      scope: item.scope,
      shared: item.shared,
      sensitive: item.sensitive,
      redacted: !exportable,
      summary: item.summary,
      ...(item.bytes !== undefined ? { bytes: item.bytes } : {}),
      ...(exportable ? { value: sanitizeExportValue(item.value ?? null) } : {}),
    };
  });

  const redactedItemCount = items.filter((item) => item.redacted).length;
  return {
    schema: LOCAL_DATA_EXPORT_SCHEMA,
    version: LOCAL_DATA_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    scope: options.scope,
    includedCategories,
    excludedCategories,
    disclosure: {
      layers: INVENTORY_LAYERS.filter((layer) => items.some((item) => item.layer === layer)),
      itemCount: items.length,
      redactedItemCount,
      omittedItemCount: redactedItemCount,
      note: 'Ordinary exports redact secrets, signed envelopes, encrypted payloads, and passkey material. Use the recovery-kit flow for recovery material.',
    },
    items,
  };
}

export class InventoryScopeError extends Error {
  constructor(message = 'This local data belongs to a different wallet or network.') {
    super(message);
    this.name = 'InventoryScopeError';
  }
}

export class LocalDataDeletionBlockedError extends Error {
  readonly blockers: InventoryItem[];
  readonly runtimeReason: string | null;
  constructor(blockers: InventoryItem[], runtimeReason: string | null = null) {
    super(
      runtimeReason ??
        `Resolve ${blockers.length} active or ambiguous transaction record${blockers.length === 1 ? '' : 's'} before deleting local data.`,
    );
    this.name = 'LocalDataDeletionBlockedError';
    this.blockers = blockers;
    this.runtimeReason = runtimeReason;
  }
}

export class LocalDataResetStaleError extends Error {
  constructor() {
    super('Local data changed after the reset preview. Refresh the preview and confirm again.');
    this.name = 'LocalDataResetStaleError';
  }
}

export interface LocalDataDeleteOptions {
  scope: LocalDataScope;
  itemIds?: string[];
  categories?: InventoryCategory[];
  includeShared?: boolean;
  env?: Partial<InventoryEnvironment>;
}

export interface LocalDataDeleteResult {
  deletedIds: string[];
  deletedByLayer: Partial<Record<InventoryLayer, number>>;
  deletedByCategory: Partial<Record<InventoryCategory, number>>;
}

function writeFilteredCollection(
  storage: InventoryStorage,
  key: string,
  update: (entries: unknown[]) => unknown[],
  extractKeys: string[],
): void {
  const raw = storage.getItem(key);
  if (raw === null) return;
  const parsed = parseJson(raw);
  if (!parsed.ok) {
    storage.removeItem(key);
    return;
  }
  if (Array.isArray(parsed.value)) {
    const next = update(parsed.value);
    if (next.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(next));
    return;
  }
  if (isRecord(parsed.value)) {
    if (Array.isArray(parsed.value.data)) {
      const next = update(parsed.value.data);
      if (next.length === 0) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify({ ...parsed.value, data: next }));
      return;
    }
    for (const container of ['entries', ...extractKeys]) {
      if (Array.isArray(parsed.value[container])) {
        const next = update(parsed.value[container] as unknown[]);
        if (next.length === 0) storage.removeItem(key);
        else {
          storage.setItem(key, JSON.stringify({ ...parsed.value, [container]: next }));
        }
        return;
      }
    }
    if (isRecord(parsed.value.state)) {
      const state = parsed.value.state;
      for (const container of ['entries', 'notifications', ...extractKeys]) {
        if (Array.isArray(state[container])) {
          const next = update(state[container] as unknown[]);
          if (next.length === 0) storage.removeItem(key);
          else {
            storage.setItem(
              key,
              JSON.stringify({
                ...parsed.value,
                state: { ...state, [container]: next },
              }),
            );
          }
          return;
        }
      }
    }
  }
  storage.removeItem(key);
}

function entryIdOf(value: unknown): string | undefined {
  return isRecord(value) && typeof value.id === 'string' ? value.id : undefined;
}

function removeSubmissionEntry(
  storage: InventoryStorage,
  collection: 'submissionOperation' | 'submissionDraft',
  entryKey: string,
): void {
  const raw = storage.getItem(SUBMISSION_KEY);
  if (raw === null) return;
  const parsed = parseJson(raw);
  if (!parsed.ok || !isRecord(parsed.value)) {
    storage.removeItem(SUBMISSION_KEY);
    return;
  }
  const state = parsed.value;
  const operations: UnknownRecord = isRecord(state.operations) ? { ...state.operations } : {};
  const drafts: UnknownRecord = isRecord(state.drafts) ? { ...state.drafts } : {};
  if (collection === 'submissionOperation') {
    delete operations[entryKey];
    for (const [draftKey, mapped] of Object.entries(drafts)) {
      if (mapped === entryKey) delete drafts[draftKey];
    }
  } else {
    delete drafts[entryKey];
  }
  if (Object.keys(operations).length === 0 && Object.keys(drafts).length === 0) {
    storage.removeItem(SUBMISSION_KEY);
    return;
  }
  storage.setItem(SUBMISSION_KEY, JSON.stringify({ ...state, operations, drafts }));
}

function removeSelectorEntry(
  storage: InventoryStorage,
  selector: Extract<InventorySelector, { mode: 'removeEntry' }>,
): void {
  if (selector.collection === 'activity') {
    writeFilteredCollection(
      storage,
      selector.key,
      (entries) => entries.filter((entry) => entryIdOf(entry) !== selector.entryKey),
      ['entries'],
    );
    return;
  }
  if (selector.collection === 'offlineQueue') {
    writeFilteredCollection(
      storage,
      selector.key,
      (entries) => entries.filter((entry) => entryIdOf(entry) !== selector.entryKey),
      [],
    );
    return;
  }
  removeSubmissionEntry(storage, selector.collection, selector.entryKey);
}

async function deleteInventoryItem(item: InventoryItem, env: InventoryEnvironment): Promise<void> {
  const selector = item.selector;
  switch (selector.layer) {
    case 'localStorage':
    case 'sessionStorage': {
      const storage = selector.layer === 'localStorage' ? env.localStorage : env.sessionStorage;
      if (!storage) return;
      if (selector.mode === 'removeKey') {
        storage.removeItem(selector.key);
      } else {
        removeSelectorEntry(storage, selector);
      }
      return;
    }
    case 'indexedDB': {
      if (!env.indexedDB) return;
      await env.indexedDB.deleteRecord(selector.database, selector.store, selector.key);
      return;
    }
    case 'cacheStorage': {
      if (!env.caches) return;
      await env.caches.delete(selector.cacheName);
      return;
    }
    case 'serviceWorker': {
      if (!env.serviceWorker) return;
      await env.serviceWorker.remove(selector.registrationId);
      return;
    }
  }
}

function assertNoRuntimeBlocker(env: InventoryEnvironment): void {
  const reason = env.runtimeBlockReason();
  if (reason) throw new LocalDataDeletionBlockedError([], reason);
}

function selectScopedItems(
  inventory: Awaited<ReturnType<typeof collectAllItems>>,
  options: LocalDataDeleteOptions,
): InventoryItem[] {
  if (options.itemIds) {
    const selected: InventoryItem[] = [];
    for (const id of options.itemIds) {
      const item = inventory.find((candidate) => candidate.id === id);
      if (!item) throw new Error(`Unknown local data item: ${id}`);
      const inScope = itemMatchesScope(item, options.scope);
      if (!inScope) {
        if (item.shared && options.includeShared) {
          selected.push(item);
          continue;
        }
        throw new InventoryScopeError(
          item.shared
            ? 'Shared local data requires explicit shared-data selection.'
            : 'That item belongs to another wallet or network.',
        );
      }
      selected.push(item);
    }
    return options.categories
      ? selected.filter((item) => options.categories!.includes(item.category))
      : selected;
  }

  const categoryFilter = options.categories ? new Set(options.categories) : null;
  return inventory.filter((item) => {
    if (categoryFilter && !categoryFilter.has(item.category)) return false;
    if (itemMatchesScope(item, options.scope)) return true;
    return options.includeShared === true && item.shared;
  });
}

function summarizeDeleted(items: InventoryItem[]): LocalDataDeleteResult {
  const deletedByLayer: Partial<Record<InventoryLayer, number>> = {};
  const deletedByCategory: Partial<Record<InventoryCategory, number>> = {};
  for (const item of items) {
    deletedByLayer[item.layer] = (deletedByLayer[item.layer] ?? 0) + 1;
    deletedByCategory[item.category] = (deletedByCategory[item.category] ?? 0) + 1;
  }
  return {
    deletedIds: items.map((item) => item.id),
    deletedByLayer,
    deletedByCategory,
  };
}

export async function deleteLocalData(
  options: LocalDataDeleteOptions,
): Promise<LocalDataDeleteResult> {
  const env = resolveInventoryEnvironment(options.env);
  assertNoRuntimeBlocker(env);
  const allItems = await collectAllItems(env);
  const selected = selectScopedItems(allItems, options);
  const sharedBlockers = allItems.filter(
    (item) => item.unresolved && (item.shared || item.scope === null),
  );
  const blockers = selected.filter((item) => item.unresolved);
  const uniqueBlockers = [...blockers];
  for (const sharedBlocker of sharedBlockers) {
    uniqueBlockers.push(sharedBlocker);
  }
  if (uniqueBlockers.length > 0) {
    throw new LocalDataDeletionBlockedError(
      uniqueBlockers.filter(
        (item, index, list) => list.findIndex((x) => x.id === item.id) === index,
      ),
    );
  }

  for (const item of selected) {
    await deleteInventoryItem(item, env);
  }
  return summarizeDeleted(selected);
}

function assertItemResolvable(item: InventoryItem, scope: LocalDataScope): void {
  if (!item.unresolved) {
    throw new Error('That item is not an active or ambiguous transaction blocker.');
  }
  if (!item.shared && !itemMatchesScope(item, scope)) {
    throw new InventoryScopeError('That transaction blocker belongs to another wallet or network.');
  }
}

/**
 * Explicit user decision to discard one active/ambiguous transaction record so
 * local data covering it can be deleted. Callers must only invoke this after
 * reviewing the transaction (or confirming it should be abandoned).
 */
export async function resolveUnresolvedInventoryItem(
  itemIdOrItem: string | InventoryItem,
  scope: LocalDataScope,
  envInput?: Partial<InventoryEnvironment>,
): Promise<InventoryItem> {
  const env = resolveInventoryEnvironment(envInput);
  const allItems = await collectAllItems(env);
  const item =
    typeof itemIdOrItem === 'string'
      ? allItems.find((candidate) => candidate.id === itemIdOrItem)
      : (allItems.find((candidate) => candidate.id === itemIdOrItem.id) ?? itemIdOrItem);
  if (!item) throw new Error('Unknown local data item.');
  assertItemResolvable(item, scope);
  await deleteInventoryItem(item, env);
  return item;
}

export interface FullResetPreview {
  scope: LocalDataScope;
  generatedAt: number;
  confirmationPhrase: string;
  totalItems: number;
  scopedItems: number;
  sharedItems: number;
  otherScopeItems: number;
  countsByLayer: Record<InventoryLayer, number>;
  countsByCategory: Record<InventoryCategory, number>;
  blockers: InventoryItem[];
  items: InventoryItem[];
  summaryLines: string[];
}

export async function previewFullLocalReset(
  scope: LocalDataScope,
  envInput?: Partial<InventoryEnvironment>,
): Promise<FullResetPreview> {
  const env = resolveInventoryEnvironment(envInput);
  const items = await collectAllItems(env);
  const blockers = items.filter((item) => item.unresolved);
  const scopedItems = items.filter((item) => itemMatchesScope(item, scope));
  const sharedItems = items.filter((item) => item.shared || item.scope === null);
  const otherScopeItems = items.filter(
    (item) => !item.shared && item.scope !== null && !itemMatchesScope(item, scope),
  );
  const countsByLayer = countBy(items, INVENTORY_LAYERS, (item) => item.layer);
  const countsByCategory = countBy(items, INVENTORY_CATEGORIES, (item) => item.category);
  const summaryLines = [
    `Reset all Wraith local data in this browser: ${items.length} item${items.length === 1 ? '' : 's'} across ${INVENTORY_LAYERS.filter((layer) => countsByLayer[layer] > 0).length} storage layers.`,
    `${scopedItems.length} scoped to ${scope.chain}/${scope.network}/${scope.account}.`,
    `${sharedItems.length} shared app record${sharedItems.length === 1 ? '' : 's'}.`,
    `${otherScopeItems.length} record${otherScopeItems.length === 1 ? '' : 's'} belonging to other wallets/networks will also be removed.`,
    ...INVENTORY_CATEGORIES.filter((category) => countsByCategory[category] > 0).map(
      (category) => `${INVENTORY_CATEGORY_LABELS[category]}: ${countsByCategory[category]}`,
    ),
    ...INVENTORY_LAYERS.filter((layer) => countsByLayer[layer] > 0).map(
      (layer) => `${layer}: ${countsByLayer[layer]}`,
    ),
    blockers.length > 0
      ? `${blockers.length} active or ambiguous transaction record${blockers.length === 1 ? '' : 's'} must be resolved first.`
      : 'No active or ambiguous transaction blockers.',
  ];
  return {
    scope,
    generatedAt: Date.now(),
    confirmationPhrase: FULL_RESET_CONFIRMATION_PHRASE,
    totalItems: items.length,
    scopedItems: scopedItems.length,
    sharedItems: sharedItems.length,
    otherScopeItems: otherScopeItems.length,
    countsByLayer,
    countsByCategory,
    blockers,
    items,
    summaryLines,
  };
}

export interface ExecuteFullResetOptions {
  preview: FullResetPreview;
  confirmation: string;
  env?: Partial<InventoryEnvironment>;
}

export async function executeFullLocalReset(
  options: ExecuteFullResetOptions,
): Promise<LocalDataDeleteResult> {
  if (options.confirmation !== options.preview.confirmationPhrase) {
    throw new Error(`Type "${options.preview.confirmationPhrase}" exactly to confirm the reset.`);
  }
  const env = resolveInventoryEnvironment(options.env);
  assertNoRuntimeBlocker(env);
  const current = await collectAllItems(env);
  const currentIds = current.map((item) => item.id).sort();
  const previewIds = options.preview.items.map((item) => item.id).sort();
  if (
    currentIds.length !== previewIds.length ||
    currentIds.some((id, index) => id !== previewIds[index])
  ) {
    throw new LocalDataResetStaleError();
  }
  const blockers = current.filter((item) => item.unresolved);
  if (blockers.length > 0) throw new LocalDataDeletionBlockedError(blockers);

  for (const item of current) {
    await deleteInventoryItem(item, env);
  }
  return summarizeDeleted(current);
}

function browserLocalStorage(): InventoryStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function browserSessionStorage(): InventoryStorage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function openExistingDatabase(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(name);
    } catch {
      resolve(null);
      return;
    }
    let missing = false;
    let settled = false;
    const finish = (value: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    request.onupgradeneeded = () => {
      missing = true;
      try {
        request.transaction?.abort();
      } catch {
        // Ignore abort failures; onerror still resolves null.
      }
    };
    request.onsuccess = () => {
      if (missing) {
        request.result.close();
        finish(null);
      } else {
        finish(request.result);
      }
    };
    request.onerror = () => finish(null);
    request.onblocked = () => finish(null);
  });
}

function readAllStoreRecords(
  db: IDBDatabase,
  database: string,
  storeName: string,
): Promise<IndexedDbInventoryRecord[]> {
  return new Promise((resolve) => {
    const records: IndexedDbInventoryRecord[] = [];
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(storeName, 'readonly');
    } catch {
      resolve(records);
      return;
    }
    const store = transaction.objectStore(storeName);
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve(records);
        return;
      }
      records.push({
        database,
        store: storeName,
        key: String(cursor.key),
        value: cursor.value,
      });
      cursor.continue();
    };
    request.onerror = () => resolve(records);
    transaction.onerror = () => resolve(records);
    transaction.onabort = () => resolve(records);
  });
}

function browserIndexedDb(): IndexedDbInventory | null {
  if (typeof indexedDB === 'undefined') return null;
  return {
    async listRecords() {
      const records: IndexedDbInventoryRecord[] = [];
      for (const [database, stores] of Object.entries(APP_IDB_STORES)) {
        const db = await openExistingDatabase(database);
        if (!db) continue;
        try {
          for (const storeName of Object.keys(stores)) {
            if (!db.objectStoreNames.contains(storeName)) continue;
            records.push(...(await readAllStoreRecords(db, database, storeName)));
          }
        } finally {
          db.close();
        }
      }
      return records;
    },
    async deleteRecord(database, storeName, key) {
      const db = await openExistingDatabase(database);
      if (!db) return;
      try {
        if (!db.objectStoreNames.contains(storeName)) return;
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).delete(key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
  };
}

function browserCaches(): CacheStorageInventory | null {
  if (typeof caches === 'undefined') return null;
  return {
    async list() {
      const names = await caches.keys();
      const out: CacheStorageInventoryRecord[] = [];
      for (const name of names) {
        if (!isAppCache(name) && !isLegacyCache(name)) continue;
        const entries: string[] = [];
        try {
          const cache = await caches.open(name);
          const requests = await cache.keys();
          for (const request of requests) entries.push(request.url);
        } catch {
          // Report the cache name even when its entries cannot be enumerated.
        }
        out.push({ name, entries });
      }
      return out;
    },
    async delete(name) {
      await caches.delete(name);
    },
  };
}

function browserServiceWorker(): ServiceWorkerInventory | null {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  return {
    async list() {
      const registrations = await navigator.serviceWorker.getRegistrations();
      const out: ServiceWorkerInventoryRecord[] = [];
      for (const registration of registrations) {
        const scriptURL =
          registration.active?.scriptURL ??
          registration.waiting?.scriptURL ??
          registration.installing?.scriptURL ??
          '';
        if (!scriptURL || !/(?:^|\/)app-sw\.js(?:\?|$)/.test(scriptURL)) continue;
        let hasPushSubscription = false;
        try {
          hasPushSubscription = (await registration.pushManager.getSubscription()) !== null;
        } catch {
          // Push manager may be unavailable.
        }
        const state =
          registration.active?.state ??
          registration.waiting?.state ??
          registration.installing?.state;
        out.push({
          id: registration.scope,
          label: 'Wraith service worker',
          scriptURL,
          scope: registration.scope,
          state,
          hasPushSubscription,
          owned: true,
        });
      }
      return out;
    },
    async remove(id) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      for (const registration of registrations) {
        if (registration.scope !== id) continue;
        try {
          const subscription = await registration.pushManager.getSubscription();
          await subscription?.unsubscribe();
        } catch {
          // Continue unregistering even if push unsubscribe fails.
        }
        await registration.unregister();
      }
    },
  };
}

export function resolveInventoryEnvironment(
  input?: Partial<InventoryEnvironment>,
): InventoryEnvironment {
  const pick = <K extends keyof InventoryEnvironment>(
    key: K,
    fallback: () => InventoryEnvironment[K],
  ): InventoryEnvironment[K] => {
    if (input && Object.prototype.hasOwnProperty.call(input, key)) {
      return (input[key] ?? null) as InventoryEnvironment[K];
    }
    return fallback();
  };
  const fallbackRuntimeBlockReason = () => transactionBlockReason() ?? activeTransactionReason();
  return {
    localStorage: pick('localStorage', browserLocalStorage),
    sessionStorage: pick('sessionStorage', browserSessionStorage),
    indexedDB: pick('indexedDB', browserIndexedDb),
    caches: pick('caches', browserCaches),
    serviceWorker: pick('serviceWorker', browserServiceWorker),
    runtimeBlockReason:
      input && typeof input.runtimeBlockReason === 'function'
        ? input.runtimeBlockReason
        : fallbackRuntimeBlockReason,
  };
}
