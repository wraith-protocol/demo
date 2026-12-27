import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { NOTIFICATIONS_STORAGE_KEY, createResilientStorage } from '@/lib/storageResilience';
import {
  NotificationIdentity,
  NotificationNetwork,
  isNotificationNetwork,
} from '@/lib/notificationIdentity';

export interface NotificationEntry {
  id: string;
  /** SHA-256 hash of the recipient's stealth meta-address. */
  owner: string;
  network: NotificationNetwork;
  title: string;
  body: string;
  /** epoch ms */
  timestamp: number;
  read: boolean;
  /** amount string e.g. "12.5" */
  amount?: string;
  /** asset/token ticker e.g. "XLM" */
  asset?: string;
  /** stealth address or sender hint */
  sender?: string;
}

interface NotificationsState {
  notifications: NotificationEntry[];
  addNotification: (n: Omit<NotificationEntry, 'read'>) => void;
  markRead: (id: string, identity: NotificationIdentity) => void;
  markUnread: (id: string, identity: NotificationIdentity) => void;
  markAllRead: (identity: NotificationIdentity) => void;
  removeNotification: (id: string, identity: NotificationIdentity) => void;
  clearAll: (identity: NotificationIdentity) => void;
  /** Derived: number of unread notifications */
  unreadCount: (identity?: NotificationIdentity | null) => number;
  forIdentity: (identity?: NotificationIdentity | null) => NotificationEntry[];
  /**
   * Search across title, body, amount, asset, and sender fields.
   * Optionally filter by `since` (epoch ms) and `until` (epoch ms).
   */
  search: (
    opts: { query?: string; since?: number; until?: number },
    identity?: NotificationIdentity | null,
  ) => NotificationEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function migrateNotification(value: unknown): NotificationEntry | null {
  if (!isRecord(value)) return null;
  const { id, owner, network, title, body, timestamp, read, amount, asset, sender } = value;
  if (
    typeof id !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(id) ||
    typeof owner !== 'string' ||
    !/^[a-f0-9]{64}$/.test(owner) ||
    !isNotificationNetwork(network) ||
    typeof title !== 'string' ||
    title.length > 100 ||
    typeof body !== 'string' ||
    body.length > 500 ||
    typeof timestamp !== 'number' ||
    !Number.isFinite(timestamp) ||
    typeof read !== 'boolean'
  ) {
    return null;
  }
  if (
    (amount !== undefined && (typeof amount !== 'string' || amount.length > 64)) ||
    (asset !== undefined && (typeof asset !== 'string' || asset.length > 16)) ||
    (sender !== undefined && (typeof sender !== 'string' || sender.length > 128))
  ) {
    return null;
  }
  return {
    id,
    owner,
    network,
    title,
    body,
    timestamp,
    read,
    ...(amount !== undefined ? { amount } : {}),
    ...(asset !== undefined ? { asset } : {}),
    ...(sender !== undefined ? { sender } : {}),
  };
}

export function migrateNotificationState(persistedState: unknown): {
  notifications: NotificationEntry[];
} {
  if (!isRecord(persistedState) || !Array.isArray(persistedState.notifications)) {
    return { notifications: [] };
  }
  return {
    notifications: persistedState.notifications
      .map(migrateNotification)
      .filter((entry): entry is NotificationEntry => entry !== null),
  };
}

function matchesIdentity(notification: NotificationEntry, identity?: NotificationIdentity | null) {
  return (
    !!identity && notification.owner === identity.owner && notification.network === identity.network
  );
}

export const useNotificationsStore = create<NotificationsState>()(
  persist(
    (set, get) => ({
      notifications: [],

      addNotification: (n) =>
        set((state) => {
          if (!migrateNotification({ ...n, read: false })) return state;
          if (
            state.notifications.find(
              (x) => x.id === n.id && x.owner === n.owner && x.network === n.network,
            )
          ) {
            return state;
          }
          return {
            notifications: [{ ...n, read: false }, ...state.notifications],
          };
        }),

      markRead: (id, identity) =>
        set((state) => ({
          notifications: state.notifications.map((n) =>
            n.id === id && matchesIdentity(n, identity) ? { ...n, read: true } : n,
          ),
        })),

      markUnread: (id, identity) =>
        set((state) => ({
          notifications: state.notifications.map((n) =>
            n.id === id && matchesIdentity(n, identity) ? { ...n, read: false } : n,
          ),
        })),

      markAllRead: (identity) =>
        set((state) => ({
          notifications: state.notifications.map((n) =>
            matchesIdentity(n, identity) ? { ...n, read: true } : n,
          ),
        })),

      removeNotification: (id, identity) =>
        set((state) => ({
          notifications: state.notifications.filter(
            (n) => n.id !== id || !matchesIdentity(n, identity),
          ),
        })),

      clearAll: (identity) =>
        set((state) => ({
          notifications: state.notifications.filter((n) => !matchesIdentity(n, identity)),
        })),

      forIdentity: (identity) => get().notifications.filter((n) => matchesIdentity(n, identity)),

      unreadCount: (identity) =>
        get().notifications.filter((n) => !n.read && matchesIdentity(n, identity)).length,

      search: ({ query, since, until }, identity) => {
        const notifications = get().forIdentity(identity);
        const q = query?.toLowerCase().trim();

        return notifications.filter((n) => {
          if (since !== undefined && n.timestamp < since) return false;
          if (until !== undefined && n.timestamp > until) return false;

          if (!q) return true;

          return (
            n.title.toLowerCase().includes(q) ||
            n.body.toLowerCase().includes(q) ||
            (n.amount !== undefined && n.amount.toLowerCase().includes(q)) ||
            (n.asset !== undefined && n.asset.toLowerCase().includes(q)) ||
            (n.sender !== undefined && n.sender.toLowerCase().includes(q))
          );
        });
      },
    }),
    {
      name: NOTIFICATIONS_STORAGE_KEY,
      storage: createJSONStorage(() => createResilientStorage(NOTIFICATIONS_STORAGE_KEY)),
      partialize: (state) => ({ notifications: state.notifications }),
    },
  ),
);
