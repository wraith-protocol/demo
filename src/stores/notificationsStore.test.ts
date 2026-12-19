import { beforeEach, describe, expect, it } from 'vitest';
import {
  migrateNotificationState,
  useNotificationsStore,
  type NotificationEntry,
} from './notificationsStore';
import type { NotificationIdentity } from '@/lib/notificationIdentity';

const walletA: NotificationIdentity = { owner: 'a'.repeat(64), network: 'stellar-testnet' };
const walletB: NotificationIdentity = { owner: 'b'.repeat(64), network: 'stellar-testnet' };
const walletAOtherNetwork: NotificationIdentity = {
  owner: walletA.owner,
  network: 'stellar-public',
};

function notification(
  identity: NotificationIdentity,
  id = 'payment-1',
): Omit<NotificationEntry, 'read'> {
  return {
    id,
    ...identity,
    title: 'Payment received',
    body: 'A payment matched your account.',
    timestamp: 100,
  };
}

describe('notifications store identity scoping', () => {
  beforeEach(() => {
    useNotificationsStore.setState({ notifications: [] });
  });

  it('isolates history and unread counts when the active identity changes', () => {
    const store = useNotificationsStore.getState();
    store.addNotification(notification(walletA));
    store.addNotification(notification(walletB));
    store.addNotification(notification(walletAOtherNetwork, 'payment-2'));

    expect(useNotificationsStore.getState().forIdentity(walletA)).toHaveLength(1);
    expect(useNotificationsStore.getState().forIdentity(walletB)).toHaveLength(1);
    expect(useNotificationsStore.getState().unreadCount(walletA)).toBe(1);
    expect(useNotificationsStore.getState().unreadCount(walletB)).toBe(1);
    expect(useNotificationsStore.getState().forIdentity(null)).toEqual([]);
  });

  it('scopes read and clear actions to the active identity', () => {
    const store = useNotificationsStore.getState();
    store.addNotification(notification(walletA));
    store.addNotification(notification(walletB));
    store.addNotification(notification(walletAOtherNetwork, 'payment-2'));

    store.markAllRead(walletA);
    expect(useNotificationsStore.getState().unreadCount(walletA)).toBe(0);
    expect(useNotificationsStore.getState().unreadCount(walletB)).toBe(1);

    store.clearAll(walletA);
    expect(useNotificationsStore.getState().forIdentity(walletA)).toEqual([]);
    expect(useNotificationsStore.getState().forIdentity(walletB)).toHaveLength(1);
    expect(useNotificationsStore.getState().forIdentity(walletAOtherNetwork)).toHaveLength(1);
  });

  it('drops legacy rows without provable ownership and strips arbitrary persisted fields', () => {
    const migrated = migrateNotificationState({
      notifications: [
        { id: 'legacy', title: 'Old', body: 'Unscoped', timestamp: 1, read: false },
        { ...notification(walletA), read: false, data: { unsafe: true } },
      ],
    });

    expect(migrated.notifications).toEqual([{ ...notification(walletA), read: false }]);
  });
});
