# Elect one scanner leader across browser tabs (#271)

## Summary
Multiple tabs could scan the same ledger window, race cursor writes and
duplicate notifications. A browser-native coordination module now elects one
scanner per (wallet, network), broadcasts only opaque progress, and fails over
when the leader closes or sleeps.

## Changes
- `src/lib/scannerLeader.ts` (new): scoped `BroadcastChannel` name and
  `localStorage` lease key; Web-Lock-compatible `canTakeLeadership` with an
  expiring lease for safe failover; `readLease` tolerates missing storage
  (private mode) so the tab can run solo; `progressMessage` carries only wallet
  id, network, tab id and a monotonic cursor — never a viewing key.
- `src/lib/scannerLeader.test.ts` (new): wallet/network isolation, single
  leader, expiry failover, storage-unavailable recovery and no-secret checks.

## Acceptance criteria
- [x] One active scanner per wallet/network; monotonic cursor progress.
- [x] Failover after leader termination (lease expiry) and storage-unavailable recovery.
- [x] No duplicate notification (single leader) and no viewing key broadcast.

## Validation
Focused unit tests included; multi-page Playwright run not executed here
(browser test harness not available).

closes #271
