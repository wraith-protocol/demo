/**
 * Demo Stellar deployment IDs.
 *
 * Canonical source of truth: wraith-protocol/contracts deployments/manifest.json.
 * This repo pins a reviewed snapshot at `./canonical-manifest.pinned.json`,
 * regenerated from a specific canonical contracts commit with
 * `pnpm regenerate:stellar-manifest <commit>`. `pnpm check:stellar-manifest`
 * fails CI when this table disagrees with the pinned canonical Stellar records,
 * and `pnpm check:stellar-manifest:remote` verifies the pinned SHA-256 against
 * the actual canonical file at `source.canonicalUrl`.
 *
 * The pinned snapshot records `stealth-announcer` and `wraith-names` on
 * `stellar-testnet`. `stealth-registry` is listed as undeployed there, so it
 * is omitted here: callers fail closed for that contract until a reviewed
 * canonical record exists.
 *
 * Rules:
 * - Update this table only together with the pinned canonical snapshot.
 * - Once the canonical Stellar records land on the contracts default branch,
 *   regenerate the pin from that merged revision with `--require-merged`.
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
  testnet: {
    announcer: 'CCJLJ2QRBJAAKIG6ELNQVXLLWMKKWVN5O2FKWUETHZGMPAD4MHK7WVWL',
    names: 'CDEMB3MAE62ZOCCKZPTYSXR5CS5WVENPOU5MDVK4PNKTZXFVDC74AFBV',
  },
  futurenet: {},
  public: {},
};
