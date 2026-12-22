import { describe, expect, it, vi } from 'vitest';
import {
  MAX_PUSH_PAYLOAD_BYTES,
  deliverPushNotification,
  parsePushPayload,
  type NotificationDeliveryDependencies,
} from './notificationPayload';
import type { NotificationIdentity } from '../lib/notificationIdentity';

const origin = 'https://demo.wraith.example';
const validPayload = {
  version: 1,
  id: 'tx:abc123',
  owner: 'a'.repeat(64),
  network: 'stellar-testnet',
  title: 'Payment received',
  body: 'A stealth payment is ready.',
  amount: '12.5',
  asset: 'XLM',
  sender: 'GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ2',
  url: '/notifications?match=abc123',
};

function createDependencies(
  ids = new Set<string>(),
  activeIdentity: NotificationIdentity | null = {
    owner: validPayload.owner,
    network: validPayload.network,
  },
) {
  const show = vi.fn(async () => undefined);
  const broadcast = vi.fn(async () => undefined);
  const dependencies: NotificationDeliveryDependencies = {
    claim: async (id) => {
      if (ids.has(id)) return false;
      ids.add(id);
      return true;
    },
    release: async (id) => {
      ids.delete(id);
    },
    getActiveIdentity: async () => activeIdentity,
    show,
    broadcast,
  };
  return { dependencies, show, broadcast };
}

describe('push notification payloads', () => {
  it('validates and delivers a versioned payload', async () => {
    const { dependencies, show, broadcast } = createDependencies();

    await expect(
      deliverPushNotification(JSON.stringify(validPayload), origin, dependencies, 1234),
    ).resolves.toBe('delivered');
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({
        title: validPayload.title,
        tag: `${validPayload.network}:${validPayload.owner}:${validPayload.id}`,
        data: expect.objectContaining({
          owner: validPayload.owner,
          network: validPayload.network,
          url: validPayload.url,
          timestamp: 1234,
        }),
      }),
    );
    expect(broadcast).toHaveBeenCalledOnce();
    expect(broadcast).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: validPayload.owner,
        network: validPayload.network,
      }),
      1234,
    );
  });

  it('rejects a duplicate after a worker restart', async () => {
    const persistedIds = new Set<string>();
    const firstWorker = createDependencies(persistedIds);
    const restartedWorker = createDependencies(persistedIds);
    const raw = JSON.stringify(validPayload);

    await expect(deliverPushNotification(raw, origin, firstWorker.dependencies)).resolves.toBe(
      'delivered',
    );
    await expect(deliverPushNotification(raw, origin, restartedWorker.dependencies)).resolves.toBe(
      'duplicate',
    );
    expect(restartedWorker.show).not.toHaveBeenCalled();
  });

  it('deduplicates independently for each owner and network', async () => {
    const persistedIds = new Set<string>();
    const first = createDependencies(persistedIds);
    const anotherOwner = createDependencies(persistedIds, {
      owner: 'b'.repeat(64),
      network: validPayload.network,
    });

    await expect(
      deliverPushNotification(JSON.stringify(validPayload), origin, first.dependencies),
    ).resolves.toBe('delivered');
    await expect(
      deliverPushNotification(
        JSON.stringify({ ...validPayload, owner: 'b'.repeat(64) }),
        origin,
        anotherOwner.dependencies,
      ),
    ).resolves.toBe('delivered');
  });

  it('suppresses an old wallet push after switching to a different wallet', async () => {
    const activeWalletB: NotificationIdentity = {
      owner: 'b'.repeat(64),
      network: validPayload.network,
    };
    const { dependencies, show, broadcast } = createDependencies(new Set(), activeWalletB);

    await expect(
      deliverPushNotification(JSON.stringify(validPayload), origin, dependencies),
    ).resolves.toBe('inactive');
    expect(show).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('displays a push for the currently active wallet', async () => {
    const activeWalletB: NotificationIdentity = {
      owner: 'b'.repeat(64),
      network: validPayload.network,
    };
    const { dependencies, show } = createDependencies(new Set(), activeWalletB);
    const walletBPayload = { ...validPayload, owner: activeWalletB.owner };

    await expect(
      deliverPushNotification(JSON.stringify(walletBPayload), origin, dependencies),
    ).resolves.toBe('delivered');
    expect(show).toHaveBeenCalledOnce();
  });

  it('suppresses the same wallet on a different active network', async () => {
    const activeIdentity: NotificationIdentity = {
      owner: validPayload.owner,
      network: 'stellar-public',
    };
    const { dependencies, show } = createDependencies(new Set(), activeIdentity);

    await expect(
      deliverPushNotification(JSON.stringify(validPayload), origin, dependencies),
    ).resolves.toBe('inactive');
    expect(show).not.toHaveBeenCalled();
  });

  it('fails closed when the active identity is unknown', async () => {
    const { dependencies, show } = createDependencies(new Set(), null);

    await expect(
      deliverPushNotification(JSON.stringify(validPayload), origin, dependencies),
    ).resolves.toBe('inactive');
    expect(show).not.toHaveBeenCalled();
  });

  it('derives a stable identity when id is omitted', () => {
    const { id: _id, ...withoutId } = validPayload;
    const raw = JSON.stringify(withoutId);
    expect(parsePushPayload(raw, origin).id).toBe(parsePushPayload(raw, origin).id);
  });

  it.each([
    ['invalid JSON', '{'],
    ['unsupported schema', JSON.stringify({ ...validPayload, version: 2 })],
    ['unexpected fields', JSON.stringify({ ...validPayload, data: { admin: true } })],
    ['invalid owner', JSON.stringify({ ...validPayload, owner: 'wallet-a' })],
    ['invalid network', JSON.stringify({ ...validPayload, network: 'unknown-network' })],
    [
      'unscoped payload',
      JSON.stringify({
        version: 1,
        id: 'legacy:123',
        title: 'Payment received',
        body: 'A payment arrived.',
        url: '/notifications',
      }),
    ],
    ['unsafe URL', JSON.stringify({ ...validPayload, url: 'https://evil.example/pay' })],
  ])('rejects %s', async (_case, raw) => {
    const { dependencies, show } = createDependencies();
    await expect(deliverPushNotification(raw, origin, dependencies)).resolves.toBe('rejected');
    expect(show).not.toHaveBeenCalled();
  });

  it('rejects payloads over the byte limit', async () => {
    const raw = JSON.stringify({ ...validPayload, body: 'x'.repeat(MAX_PUSH_PAYLOAD_BYTES) });
    const { dependencies, show } = createDependencies();
    await expect(deliverPushNotification(raw, origin, dependencies)).resolves.toBe('rejected');
    expect(show).not.toHaveBeenCalled();
  });

  it('releases the identity when delivery fails', async () => {
    const ids = new Set<string>();
    const { dependencies } = createDependencies(ids);
    dependencies.show = vi.fn(async () => {
      throw new Error('notification unavailable');
    });

    await expect(
      deliverPushNotification(JSON.stringify(validPayload), origin, dependencies),
    ).rejects.toThrow('notification unavailable');
    expect(ids.size).toBe(0);
  });
});
