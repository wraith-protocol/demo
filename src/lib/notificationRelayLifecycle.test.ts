import { describe, expect, it, vi } from 'vitest';
import { replaceNotificationRelaySubscription } from './notificationRelayLifecycle';
import type { RelayLifecycleDependencies, RelayTarget } from './notificationRelayLifecycle';

const walletA: RelayTarget = {
  owner: 'a'.repeat(64),
  network: 'stellar-testnet',
  relayUrl: 'https://relay.example/api',
};
const walletB: RelayTarget = {
  owner: 'b'.repeat(64),
  network: 'stellar-testnet',
  relayUrl: 'https://relay.example/api',
};

describe('notification relay identity lifecycle', () => {
  it('closes the old relay subscription before registering the new wallet', async () => {
    const calls: string[] = [];
    const dependencies: RelayLifecycleDependencies = {
      unsubscribe: vi.fn(async (identity) => {
        calls.push(`unsubscribe:${identity.owner}`);
      }),
      subscribe: vi.fn(async (identity) => {
        calls.push(`subscribe:${identity.owner}`);
      }),
    };

    await replaceNotificationRelaySubscription(walletA, walletB, dependencies);

    expect(calls).toEqual([`unsubscribe:${walletA.owner}`, `subscribe:${walletB.owner}`]);
  });

  it('closes the relay subscription when there is no replacement identity', async () => {
    const unsubscribe = vi.fn(async () => undefined);
    const subscribe = vi.fn(async () => undefined);

    await replaceNotificationRelaySubscription(walletA, null, { unsubscribe, subscribe });

    expect(unsubscribe).toHaveBeenCalledWith(walletA, walletA.relayUrl);
    expect(subscribe).not.toHaveBeenCalled();
  });
});
