/**
 * Cross-tab scanner leader election (#271).
 *
 * One tab per (wallet, network) scans at a time. Coordination uses
 * BroadcastChannel for messages, Web Locks for mutual exclusion, and a
 * localStorage lease for failover when the active tab closes or sleeps.
 * Only opaque ids are broadcast — no viewing key ever crosses origins.
 */
export interface LeaderScope { walletId: string; network: string }

export const channelName = (scope: LeaderScope): string =>
  `scanner-leader:${scope.walletId}:${scope.network}`;

export const leaseKey = (scope: LeaderScope): string =>
  `scanner-leader-lease:${scope.walletId}:${scope.network}`;

export interface Lease {
  ownerId: string;
  expiresAt: number;
}

/** Storage may be unavailable (private mode); the caller then runs solo. */
export function readLease(storage: Storage | undefined, scope: LeaderScope, now: number): Lease | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(leaseKey(scope));
    if (!raw) return null;
    const lease = JSON.parse(raw) as Lease;
    return lease.expiresAt > now ? lease : null; // expired lease is free
  } catch {
    return null;
  }
}

export function canTakeLeadership(
  storage: Storage | undefined,
  scope: LeaderScope,
  ownerId: string,
  now: number,
  leaseDurationMs = 30_000,
): boolean {
  const lease = readLease(storage, scope, now);
  if (lease && lease.ownerId !== ownerId) return false;
  try {
    storage?.setItem(leaseKey(scope), JSON.stringify({ ownerId, expiresAt: now + leaseDurationMs }));
  } catch {
    // Coordination storage unavailable: this tab may run as the sole scanner.
  }
  return true;
}

/** Progress messages are opaque: no viewing key or secret is broadcast. */
export function progressMessage(scope: LeaderScope, ownerId: string, cursor: number) {
  return { type: 'scan-progress', scope, ownerId, cursor };
}
