import { isNotificationIdentity, type NotificationIdentity } from '../lib/notificationIdentity';

export const ACTIVE_NOTIFICATION_IDENTITIES_STORE = 'active-notification-identities';

interface StoredIdentity extends NotificationIdentity {
  clientId: string;
}

export function createActiveNotificationIdentitiesStore(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(ACTIVE_NOTIFICATION_IDENTITIES_STORE)) {
    db.createObjectStore(ACTIVE_NOTIFICATION_IDENTITIES_STORE, { keyPath: 'clientId' });
  }
}

export function setActiveNotificationIdentity(
  db: IDBDatabase,
  clientId: string,
  identity: NotificationIdentity | null,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(ACTIVE_NOTIFICATION_IDENTITIES_STORE, 'readwrite');
    const store = transaction.objectStore(ACTIVE_NOTIFICATION_IDENTITIES_STORE);
    if (identity) {
      store.put({ clientId, ...identity } satisfies StoredIdentity);
    } else {
      store.delete(clientId);
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export function getActiveNotificationIdentity(
  db: IDBDatabase,
  clientIds: string[],
): Promise<NotificationIdentity | null> {
  if (clientIds.length !== 1) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(ACTIVE_NOTIFICATION_IDENTITIES_STORE, 'readonly');
    const request = transaction.objectStore(ACTIVE_NOTIFICATION_IDENTITIES_STORE).get(clientIds[0]);
    request.onsuccess = () => {
      const record: unknown = request.result;
      resolve(
        isNotificationIdentity(record) ? { owner: record.owner, network: record.network } : null,
      );
    };
    request.onerror = () => reject(request.error);
  });
}
