/// <reference lib="webworker" />
/// <reference path="../vite-env.d.ts" />
import { matchPrecache, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { setCacheNameDetails } from 'workbox-core';
import { APP_VERSION } from '../lib/appCompatibility';
import { approveUpdate } from './updateActivation';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkFirst, CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { CACHE_PREFIX, CACHE_VERSION_SUFFIX, cacheName, purgeObsoleteCaches } from '../lib/swCache';
import { fetchEventPages } from '../lib/stellar/rpcEvents';
import { getStellarContractId, getStellarNetworkConfig } from '../lib/stellar/deployments';
import { retentionGapFromError, type RetentionGap } from '../lib/stellar/scannerCursor';
import { decodeAnnouncementEvents } from '../lib/stellar/announcementEvent';
import { scanPages, deliverMatch, type MatchNotifier } from './backgroundScan';
import { createIdbScanKeyBackend } from './idbScanKeyBackend';
import { findSpendingSecretField, removeScanKey } from './scanKeyStore';
import {
  removeStoreRecords,
  scrubLegacySpendingMaterial,
  upsertAccountRecord,
} from './accountRecords';
import { validateMainThreadMessage } from '../lib/workerProtocol';
import {
  deliverPushNotification,
  type NotificationPresentation,
  type ValidatedPushPayload,
} from './notificationPayload';
import {
  NOTIFICATION_STORE_NAME,
  claimNotificationId,
  createNotificationStore,
  pruneNotificationIds,
  releaseNotificationId,
} from './notificationStore';
import {
  createActiveNotificationIdentitiesStore,
  getActiveNotificationIdentity,
  setActiveNotificationIdentity,
} from './activeNotificationIdentityStore';
import { validateMainThreadMessage } from '../lib/workerProtocol';

declare const self: ServiceWorkerGlobalScope;

// ─── Explicit cache versioning ─────────────────────────────────────────────────
// Every cache this worker owns is named `wraith-<kind>-v<CACHE_VERSION>`. The
// version lives in the name, so a cache-schema change writes to a fresh cache
// and deletes the old one during activation instead of mutating entries in
// place. Bump CACHE_VERSION in src/lib/swCache.ts to migrate.
setCacheNameDetails({
  prefix: CACHE_PREFIX,
  suffix: CACHE_VERSION_SUFFIX,
  precache: 'precache',
  runtime: 'runtime',
});

// ─── Workbox precache ──────────────────────────────────────────────────────────
// vite-plugin-pwa injects the manifest list here at build time.
// In dev mode (when devOptions.enabled=true) this is an empty array.
precacheAndRoute(self.__WB_MANIFEST);

// ─── SPA Navigation Route ────────────────────────────────────────────────────
// Serves the precached index.html shell for all navigation requests so
// first offline reloads and client-side route transitions (e.g. /send) work
// when offline.
const navigationHandler = createHandlerBoundToURL('index.html');
registerRoute(new NavigationRoute(navigationHandler));

// ─── Runtime caching ──────────────────────────────────────────────────────────
const RPC_HOSTNAMES = [
  'soroban-testnet.stellar.org',
  'horizen-testnet.rpc.caldera.xyz',
  'horizon-testnet.stellar.org',
];

// NetworkFirst for all RPC endpoints
registerRoute(
  ({ url }) => RPC_HOSTNAMES.some((h) => url.hostname.includes(h)),
  new NetworkFirst({
    cacheName: cacheName('rpc'),
    networkTimeoutSeconds: 10,
    plugins: [
      new ExpirationPlugin({ maxEntries: 50, maxAgeSeconds: 60 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
);

// CacheFirst for Google Fonts CSS
registerRoute(
  /^https:\/\/fonts\.googleapis\.com\/.*/i,
  new CacheFirst({
    cacheName: cacheName('fonts-styles'),
    plugins: [
      new ExpirationPlugin({ maxEntries: 10, maxAgeSeconds: 31536000 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
);

// CacheFirst for Google Fonts files
registerRoute(
  /^https:\/\/fonts\.gstatic\.com\/.*/i,
  new CacheFirst({
    cacheName: cacheName('fonts-files'),
    plugins: [
      new ExpirationPlugin({ maxEntries: 30, maxAgeSeconds: 31536000 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
);

// ─── Runtime caching: optional chain & media assets ──────────────────────────
// The application shell (HTML, critical CSS, the entry bootstrap JS) is
// precached — see vite.config.ts globPatterns. All other JS chunks (route
// chunks, chain SDKs) and media are NOT precached. They are cached on first
// use in bounded, expiring caches so a deploy or storage pressure cannot let
// them grow without bound. Vite hashes file names by content, so CacheFirst is
// safe: a new deploy serves new URLs and automatically busts old entries.
//
// NOTE: Workbox RegExpRoute evaluates the full `request.url` href, so a
// pattern anchored with `^/` would never match `https://host/assets/file.js`.
// All same-origin asset routes therefore use a callback that tests
// `url.pathname` directly.

// JS chunks — non-bootstrap route chunks, chain SDKs, workers.
// Excludes the entry bootstrap (assets/index-*.js) which is already precached.
registerRoute(
  ({ url, sameOrigin }) =>
    sameOrigin && url.pathname.startsWith('/assets/') && url.pathname.endsWith('.js'),
  new CacheFirst({
    cacheName: cacheName('assets'),
    plugins: [
      new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 7 * 24 * 60 * 60 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
);

// Images — icons, OG image, logos, favicons not already precached.
registerRoute(
  ({ url, sameOrigin }) => sameOrigin && /\.(?:png|jpg|jpeg|svg|gif|webp|ico)$/i.test(url.pathname),
  new CacheFirst({
    cacheName: cacheName('images'),
    plugins: [
      new ExpirationPlugin({ maxEntries: 40, maxAgeSeconds: 30 * 24 * 60 * 60 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
);

// ─── Stellar Notification Service Worker logic ────────────────────────────────
// (merged from src/sw/stellar-notification-sw.ts)

const DB_NAME = 'wraith-stellar-notifications';
const DB_VERSION = 3;
const STORE_NAME = 'viewing-keys';
const SYNC_TAG = 'stellar-payment-scan';
const SYNC_INTERVAL_MINUTES = 15;

// Wave 9 (#184): tag the page registers when it enqueues offline work.
// The SW can't read the page's localStorage queue, so it just nudges every
// client to run reconciliation itself.
const QUEUE_SYNC_TAG = 'wraith-offline-queue';

interface StoredViewingKey {
  publicKey: string;
  lastScannedLedger?: number;
  timestamp: number;
  relayUrl?: string;
  metaAddressHash?: string;
  pushSubscription?: PushSubscriptionJSON;
}

interface PushSubscriptionJSON {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

interface NotificationData {
  id: string;
  stealthAddress?: string;
  amount?: string;
  asset?: string;
  sender?: string;
  timestamp: number;
  url: string;
}

// ── IndexedDB helpers ──────────────────────────────────────────────────────────

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'publicKey' });
        store.createIndex('timestamp', 'timestamp', { unique: false });
      }
      createNotificationStore(db);
      createActiveNotificationIdentitiesStore(db);
    };
  });
}

async function updateLastScannedLedger(
  db: IDBDatabase,
  publicKey: string,
  ledger: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(publicKey);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const data = request.result as StoredViewingKey;
      if (data) {
        data.lastScannedLedger = ledger;
        data.timestamp = Date.now();
        const updateRequest = store.put(data);
        updateRequest.onerror = () => reject(updateRequest.error);
        updateRequest.onsuccess = () => resolve();
      } else {
        resolve();
      }
    };
  });
}

// ── Stellar RPC helpers ────────────────────────────────────────────────────────
//
// Event reads go through the shared, paginated implementation in
// src/lib/stellar/rpcEvents.ts. It follows the RPC cursor to the end of the
// committed boundary, maps out-of-range requests to retention gaps, and reports
// progress per page so a sync that is killed mid-way restarts at the first
// ledger proven fully announced instead of at the tip. A page boundary can
// split one ledger, so the boundary ledger is re-read rather than skipped.

async function notifyRetentionGap(publicKey: string, gap: RetentionGap): Promise<void> {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    client.postMessage({ type: 'STELLAR_SCAN_RETENTION_GAP', publicKey, ...gap });
  }
}

const matchNotifier: MatchNotifier = {
  showNotification: (title, options) => self.registration.showNotification(title, options),
  broadcast: async (message) => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) client.postMessage(message);
  },
};

/**
 * Scans from the stored cursor through the shared lossless pager. The sealed scan key is
 * opened first, so a locked or unregistered account costs no network. Each page is matched
 * and notified BEFORE its cursor is persisted, and a lock between pages stops the scan
 * without committing the unread page.
 */
async function scanStoredKey(
  db: IDBDatabase,
  storedKey: StoredViewingKey,
  startLedger: number | undefined,
): Promise<void> {
  await scanPages({
    backend: createIdbScanKeyBackend(),
    publicKey: storedKey.publicKey,
    notifyMatch: (match) => deliverMatch(matchNotifier, match),
    readPages: (onPage) =>
      fetchEventPages({
        rpcUrl: getStellarNetworkConfig().rpcUrl,
        contractId: getStellarContractId('announcer'),
        // undefined lets the module clamp a first scan to the retention window.
        startLedger,
        onPage: (page) =>
          onPage({
            announcements: decodeAnnouncementEvents(page.events),
            committedLedger: page.committedLedger,
          }),
      }),
    commit: (nextLedger) => updateLastScannedLedger(db, storedKey.publicKey, nextLedger),
  });
}

async function scrubLegacyKeys(): Promise<void> {
  try {
    const db = await openDB();
    try {
      const scrubbed = await scrubLegacySpendingMaterial(db, STORE_NAME);
      if (scrubbed > 0)
        console.log('[app-sw] Removed legacy key fields from ' + scrubbed + ' record(s)');
    } finally {
      db.close();
    }
  } catch (error) {
    console.error('[app-sw] Legacy key scrub failed:', error);
  }
}

// ── Background sync handler ────────────────────────────────────────────────────

async function handleSync(): Promise<void> {
  try {
    const db = await openDB();
    const allKeys = await new Promise<StoredViewingKey[]>((resolve, reject) => {
      const transaction = db.transaction([STORE_NAME], 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.getAll();
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result || []);
    });

    for (const storedKey of allKeys) {
      try {
        await scanStoredKey(db, storedKey, storedKey.lastScannedLedger);
      } catch (error) {
        const gap = retentionGapFromError(error);
        if (!gap) throw error;
        // A stored cursor that fell out of the window is never advanced
        // silently: surface the gap so the page can offer a recovery scan.
        await notifyRetentionGap(storedKey.publicKey, gap);
      }
    }

    db.close();
  } catch (error) {
    console.error('Background sync error:', error);
  }
}

// ── SW lifecycle ───────────────────────────────────────────────────────────────

// No `skipWaiting()` in `install` on purpose. A newly installed worker stays in
// the `waiting` state until the page posts SKIP_WAITING (the "Reload" action in
// the update prompt), so a deploy can never swap the app underneath an in-flight
// transaction. A first install activates without waiting for anything.

async function registerPeriodicSync(): Promise<void> {
  if (!('periodicSync' in self.registration)) return;

  try {
    await (
      self.registration as ServiceWorkerRegistration & {
        periodicSync: { register(tag: string, opts: object): Promise<void> };
      }
    ).periodicSync.register(SYNC_TAG, {
      minInterval: SYNC_INTERVAL_MINUTES * 60 * 1000,
    });
    console.log('[app-sw] Periodic sync registered');
  } catch (error) {
    console.error('[app-sw] Failed to register periodic sync:', error);
  }
}

self.addEventListener('activate', (event) => {
  console.log('[app-sw] Activating');
  event.waitUntil(
    (async () => {
      const shell = await matchPrecache('index.html');
      if (!shell?.ok) throw new Error('The new application shell is not ready');
      await purgeObsoleteCaches(self.caches);
      await Promise.all([self.clients.claim(), scrubLegacyKeys(), registerPeriodicSync()]);
    })(),
  );
});

// ── Background sync event ──────────────────────────────────────────────────────

self.addEventListener('sync', (event) => {
  if (event.tag === SYNC_TAG) {
    event.waitUntil(handleSync());
    return;
  }
  if (event.tag === QUEUE_SYNC_TAG) {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          client.postMessage({ type: 'OFFLINE_QUEUE_FLUSH' });
        }
      }),
    );
  }
});

// ── Notification click ─────────────────────────────────────────────────────────

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  const data = notification.data as NotificationData;
  notification.close();

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // Focus existing Wraith tab and navigate to /notifications
      const existing = clientList.find((c) => c.url.includes(self.location.origin) && 'focus' in c);
      if (existing) {
        (existing as WindowClient).focus();
        (existing as WindowClient).navigate(data?.url ?? '/notifications');
        // Also post match info so the page can pre-highlight it
        if (data?.stealthAddress) {
          existing.postMessage({ type: 'NAVIGATE_TO_MATCH', stealthAddress: data.stealthAddress });
        }
        return;
      }
      return self.clients.openWindow(data?.url ?? '/notifications');
    }),
  );
});

// ── Message handler ────────────────────────────────────────────────────────────

self.addEventListener('message', (event) => {
  const { type, publicKey } = event.data ?? {};

  if (type === 'SET_ACTIVE_NOTIFICATION_IDENTITY') {
    const validation = validateMainThreadMessage(event.data);
    if (!validation.valid || validation.data.type !== 'SET_ACTIVE_NOTIFICATION_IDENTITY') {
      console.warn('[app-sw] Ignored invalid active notification identity message');
      return;
    }
    const source = event.source as Client | null;
    if (!source?.id) {
      console.warn('[app-sw] Ignored invalid active notification identity');
      return;
    }
    event.waitUntil(
      openDB().then(async (db) => {
        try {
          await setActiveNotificationIdentity(db, source.id, validation.data.identity);
        } finally {
          db.close();
        }
      }),
    );
    return;
  }

  const forbidden = findSpendingSecretField(event.data);
  if (forbidden) {
    console.error('[app-sw] Dropped message: "' + forbidden + '" must never reach the worker');
    (event.source as Client)?.postMessage({
      type: 'VIEWING_KEY_ERROR',
      error: 'Spending secrets are not accepted by the service worker',
    });
    return;
  }

  if (type === 'SKIP_WAITING') {
    event.waitUntil(
      (async () => {
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        const ready = await approveUpdate(clients);
        event.ports[0]?.postMessage({ ready });
        if (ready) await self.skipWaiting();
      })(),
    );
    return;
  }

  if (type === 'GET_APP_VERSION') {
    event.ports[0]?.postMessage(APP_VERSION);
    return;
  }

  if (type === 'RECOVER_SCAN_CURSOR') {
    event.waitUntil(
      (async () => {
        const db = await openDB();
        try {
          const recoveryLedger = Number(event.data.oldestAvailableLedger);
          if (
            typeof publicKey !== 'string' ||
            !Number.isSafeInteger(recoveryLedger) ||
            recoveryLedger <= 0
          ) {
            return;
          }
          const storedKey = await new Promise<StoredViewingKey | undefined>((resolve, reject) => {
            const request = db
              .transaction(STORE_NAME, 'readonly')
              .objectStore(STORE_NAME)
              .get(publicKey);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve(request.result);
          });
          if (!storedKey) return;
          await scanStoredKey(db, storedKey, recoveryLedger);
          const clients = await self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
          });
          clients.forEach((client) =>
            client.postMessage({ type: 'STELLAR_SCAN_RECOVERY_COMPLETE', publicKey }),
          );
        } finally {
          db.close();
        }
      })(),
    );
    return;
  }

  if (type === 'REGISTER_VIEWING_KEY') {
    event.waitUntil(
      (async () => {
        try {
          if (typeof publicKey !== 'string' || publicKey.length === 0) {
            throw new Error('Missing publicKey');
          }
          const db = await openDB();
          try {
            await upsertAccountRecord(db, STORE_NAME, publicKey);
          } finally {
            db.close();
          }
          (event.source as Client)?.postMessage({ type: 'VIEWING_KEY_REGISTERED' });
        } catch (error) {
          console.error('[app-sw] Failed to register viewing key:', error);
          (event.source as Client)?.postMessage({
            type: 'VIEWING_KEY_ERROR',
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      })(),
    );
  }

  if (type === 'UNREGISTER_VIEWING_KEY') {
    event.waitUntil(
      (async () => {
        try {
          const db = await openDB();
          const transaction = db.transaction([STORE_NAME], 'readwrite');
          const store = transaction.objectStore(STORE_NAME);
          await new Promise<void>((resolve, reject) => {
            const request = store.delete(publicKey);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve();
          });

          await removeScanKey(createIdbScanKeyBackend(), publicKey);

          // Unregister periodic sync if no keys remain
          const allKeys = await new Promise<StoredViewingKey[]>((resolve, reject) => {
            const tx = db.transaction([STORE_NAME], 'readonly');
            const st = tx.objectStore(STORE_NAME);
            const req = st.getAll();
            req.onerror = () => reject(req.error);
            req.onsuccess = () => resolve(req.result || []);
          });
          db.close();

          if (allKeys.length === 0 && 'periodicSync' in self.registration) {
            await (
              self.registration as ServiceWorkerRegistration & {
                periodicSync: { unregister(tag: string): Promise<void> };
              }
            ).periodicSync.unregister(SYNC_TAG);
          }

          (event.source as Client)?.postMessage({ type: 'VIEWING_KEY_UNREGISTERED' });
        } catch (error) {
          console.error('[app-sw] Failed to unregister viewing key:', error);
        }
      })(),
    );
  }

  if (type === 'TRIGGER_SCAN') {
    event.waitUntil(handleSync());
  }

  // Wallet-scoped deletion and full local reset from the privacy controls. The
  // page clears the scan-key database it shares with this worker; the worker
  // clears the records only it owns and stops background scanning once no
  // account is left, then acknowledges on the reply port.
  if (type === 'CLEAR_LOCAL_DATA') {
    const validated = validateMainThreadMessage(event.data);
    const reply = event.ports[0] ?? (event.source as Client | null);
    if (!validated.valid || validated.data.type !== 'CLEAR_LOCAL_DATA') {
      console.error('[app-sw] Dropped invalid CLEAR_LOCAL_DATA message');
      return;
    }
    const request = validated.data;
    event.waitUntil(
      (async () => {
        const db = await openDB();
        let removedRecords = 0;
        let remaining = 0;
        try {
          if (request.scope === 'wallet') {
            removedRecords = await removeStoreRecords(db, STORE_NAME, request.publicKey);
          } else {
            removedRecords =
              (await removeStoreRecords(db, STORE_NAME, null)) +
              (await removeStoreRecords(db, NOTIFICATION_STORE_NAME, null));
          }
          remaining = await new Promise<number>((resolve, reject) => {
            const count = db.transaction([STORE_NAME], 'readonly').objectStore(STORE_NAME).count();
            count.onerror = () => reject(count.error);
            count.onsuccess = () => resolve(count.result);
          });
        } finally {
          db.close();
        }
        if (remaining === 0 && 'periodicSync' in self.registration) {
          try {
            await (
              self.registration as ServiceWorkerRegistration & {
                periodicSync: { unregister(tag: string): Promise<void> };
              }
            ).periodicSync.unregister(SYNC_TAG);
          } catch (error) {
            console.error('[app-sw] Failed to unregister periodic sync:', error);
          }
        }
        reply?.postMessage({
          type: 'LOCAL_DATA_CLEARED',
          requestId: request.requestId,
          removedRecords,
        });
      })(),
    );
  }

  // Push subscription management
  if (type === 'REGISTER_PUSH_SUBSCRIPTION') {
    event.waitUntil(
      (async () => {
        try {
          const { subscription, metaAddressHash, relayUrl } = event.data ?? {};
          if (!subscription || !metaAddressHash) {
            throw new Error('Missing subscription or metaAddressHash');
          }

          // Store subscription info in IndexedDB
          const db = await openDB();
          const transaction = db.transaction([STORE_NAME], 'readwrite');
          const store = transaction.objectStore(STORE_NAME);

          // Update existing entry or create new one
          const existing = await new Promise<StoredViewingKey | undefined>((resolve, reject) => {
            const request = store.get(subscription.keys?.p256dh || 'default');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve(request.result);
          });

          const entry: StoredViewingKey = existing || {
            publicKey: subscription.keys?.p256dh || 'default',
            timestamp: Date.now(),
          };

          // Store relay URL and meta-address hash
          (entry as any).relayUrl = relayUrl;
          (entry as any).metaAddressHash = metaAddressHash;
          (entry as any).pushSubscription = subscription;

          await new Promise<void>((resolve, reject) => {
            const request = store.put(entry);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve();
          });

          db.close();
          (event.source as Client)?.postMessage({ type: 'PUSH_SUBSCRIPTION_REGISTERED' });
        } catch (error) {
          console.error('[app-sw] Failed to register push subscription:', error);
          (event.source as Client)?.postMessage({
            type: 'PUSH_SUBSCRIPTION_ERROR',
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      })(),
    );
  }

  if (type === 'UNREGISTER_PUSH_SUBSCRIPTION') {
    event.waitUntil(
      (async () => {
        try {
          const { subscription, metaAddressHash } = event.data ?? {};
          if (!subscription) {
            throw new Error('Missing subscription');
          }

          const db = await openDB();
          const transaction = db.transaction([STORE_NAME], 'readwrite');
          const store = transaction.objectStore(STORE_NAME);

          // Remove push subscription from entry
          const existing = await new Promise<StoredViewingKey | undefined>((resolve, reject) => {
            const request = store.get(subscription.keys?.p256dh || 'default');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => resolve(request.result);
          });

          if (existing) {
            delete (existing as any).relayUrl;
            delete (existing as any).metaAddressHash;
            delete (existing as any).pushSubscription;

            await new Promise<void>((resolve, reject) => {
              const request = store.put(existing);
              request.onerror = () => reject(request.error);
              request.onsuccess = () => resolve();
            });
          }

          db.close();
          (event.source as Client)?.postMessage({ type: 'PUSH_SUBSCRIPTION_UNREGISTERED' });
        } catch (error) {
          console.error('[app-sw] Failed to unregister push subscription:', error);
          (event.source as Client)?.postMessage({
            type: 'PUSH_SUBSCRIPTION_ERROR',
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      })(),
    );
  }
});

// ── Push (future) ──────────────────────────────────────────────────────────────

async function broadcastToClients(payload: ValidatedPushPayload, timestamp: number): Promise<void> {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    client.postMessage({
      type: 'WRAITH_NOTIFICATION',
      channel: 'wraith-notifications',
      payload,
      timestamp,
    });
  }
}

self.addEventListener('push', (event: PushEvent) => {
  event.waitUntil(
    (async () => {
      const db = await openDB();
      try {
        const result = await deliverPushNotification(
          event.data?.text() ?? '',
          self.location.origin,
          {
            claim: (id) => claimNotificationId(db, id),
            release: (id) => releaseNotificationId(db, id),
            getActiveIdentity: async () => {
              const clients = await self.clients.matchAll({
                type: 'window',
                includeUncontrolled: true,
              });
              const focused = clients.filter(
                (client): client is WindowClient =>
                  client.url.startsWith(self.location.origin) && client.focused,
              );
              return getActiveNotificationIdentity(
                db,
                focused.map((client) => client.id),
              );
            },
            show: (presentation: NotificationPresentation) =>
              self.registration.showNotification(presentation.title, {
                body: presentation.body,
                icon: '/favicon-32x32.png',
                badge: '/favicon-16x16.png',
                tag: presentation.tag,
                data: presentation.data,
              }),
            broadcast: broadcastToClients,
          },
        );
        if (result === 'rejected') console.warn('[app-sw] Rejected invalid push payload');
        if (result === 'inactive')
          console.info('[app-sw] Suppressed notification for inactive identity');
        if (result === 'duplicate') console.log('[app-sw] Skipped duplicate notification');
        if (result === 'delivered') await pruneNotificationIds(db);
      } finally {
        db.close();
      }
    })(),
  );
});

export {};
