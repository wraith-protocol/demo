import { describe, expect, it } from 'vitest';
import { channelName, leaseKey, readLease, canTakeLeadership, progressMessage } from './scannerLeader';

const scope = { walletId: 'w1', network: 'testnet' };
const now = 1_000_000;

describe('cross-tab scanner leader election (#271)', () => {
  it('isolates wallets and networks', () => {
    expect(channelName(scope)).toBe('scanner-leader:w1:testnet');
    expect(channelName({ ...scope, network: 'mainnet' })).not.toBe(channelName(scope));
    expect(leaseKey({ ...scope, walletId: 'w2' })).not.toBe(leaseKey(scope));
  });
  it('allows one leader and failover after lease expiry', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } as Storage;
    expect(canTakeLeadership(storage, scope, 'tab-a', now)).toBe(true);
    expect(canTakeLeadership(storage, scope, 'tab-b', now)).toBe(false);
    expect(canTakeLeadership(storage, scope, 'tab-b', now + 31_000)).toBe(true); // failover
  });
  it('recovers when coordination storage is unavailable', () => {
    expect(canTakeLeadership(undefined, scope, 'tab-a', now)).toBe(true);
  });
  it('never broadcasts a viewing key', () => {
    const msg = progressMessage(scope, 'tab-a', 42);
    expect(JSON.stringify(msg)).not.toMatch(/key|secret|viewing/i);
  });
});
