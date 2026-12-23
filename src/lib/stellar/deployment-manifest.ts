/**
 * Demo Stellar deployment IDs.
 *
 * Canonical source of truth: wraith-protocol/contracts deployments/manifest.json.
 * This repo pins a reviewed snapshot at `./canonical-manifest.pinned.json`.
 * `pnpm check:stellar-manifest` fails CI when this table disagrees with the
 * pinned canonical Stellar records, and fails when this table contains an ID
 * that has no canonical record (independently authored IDs are rejected).
 *
 * The pinned canonical manifest currently contains no `chain: stellar`
 * deployment record. This table is therefore intentionally empty: all callers
 * fail closed until a reviewed canonical Stellar record is pinned and this
 * table is updated in the same change.
 *
 * Rules:
 * - Update this table only together with the pinned canonical snapshot.
 * - Omit contracts with no verified canonical deployment on a network so
 *   callers fail closed instead of using a stale/fallback ID.
 * - `VITE_STELLAR_*_CONTRACT_ID` overrides are explicit, narrow, and validated
 *   by `deployments.ts`; blank overrides are ignored.
 */

/** Stellar networks this app knows how to talk to. */
export type StellarNetworkName = 'testnet' | 'futurenet' | 'public';

/** Wraith contracts the demo app calls. */
export type StellarContractName = 'announcer' | 'registry' | 'names';

export type StellarContractDeployments = Readonly<Partial<Record<StellarContractName, string>>>;

export const STELLAR_DEPLOYMENT_MANIFEST: Readonly<
  Record<StellarNetworkName, StellarContractDeployments>
> = {
  testnet: {},
  futurenet: {},
  public: {},
};
