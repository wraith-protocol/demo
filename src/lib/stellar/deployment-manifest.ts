import pinned from './canonical-manifest.pinned.json';

/**
 * Demo Stellar deployment IDs.
 *
 * Canonical source of truth: wraith-protocol/contracts deployments/manifest.json.
 * This repo pins a reviewed snapshot at `./canonical-manifest.pinned.json`.
 * `pnpm check:stellar-manifest` fails CI when this table drifts from that
 * pinned snapshot, and fails when a canonical Stellar deployment record appears
 * with different IDs.
 *
 * Rules:
 * - Update this table only together with the pinned canonical snapshot.
 * - Omit contracts with no verified deployment on a network so callers fail
 *   closed instead of using a stale/fallback ID.
 * - `VITE_STELLAR_*_CONTRACT_ID` overrides are explicit, narrow, and validated
 *   by `deployments.ts`; blank overrides are ignored.
 */

/** Stellar networks this app knows how to talk to. */
export type StellarNetworkName = 'testnet' | 'futurenet' | 'public';

/** Wraith contracts the demo app calls. */
export type StellarContractName = 'announcer' | 'registry' | 'names';

export type StellarContractDeployments = Readonly<Partial<Record<StellarContractName, string>>>;

type PinnedDemoManifest = {
  demo: {
    stellar: Record<StellarNetworkName, StellarContractDeployments>;
  };
};

const pinnedManifest = pinned as PinnedDemoManifest;

export const STELLAR_DEPLOYMENT_MANIFEST: Readonly<
  Record<StellarNetworkName, StellarContractDeployments>
> = {
  testnet: {
    announcer: 'CCJLJ2QRBJAAKIG6ELNQVXLLWMKKWVN5O2FKWUETHZGMPAD4MHK7WVWL',
    registry: 'CC2LAUCXYOPJ4DV4CYXNXYAXRDVOTMAWFF76W4WFD5OVQBD6TN4PYYJ5',
  },
  futurenet: {},
  public: {},
};

// Compile-time/runtime sanity check: the auditable table must match the pinned
// snapshot. The CI script is the authoritative gate; this keeps local drift obvious.
for (const network of Object.keys(STELLAR_DEPLOYMENT_MANIFEST) as StellarNetworkName[]) {
  const table = STELLAR_DEPLOYMENT_MANIFEST[network];
  const snapshot = pinnedManifest.demo.stellar[network];
  for (const contract of ['announcer', 'registry', 'names'] as const) {
    if ((table[contract] ?? '') !== (snapshot?.[contract] ?? '')) {
      throw new Error(
        `Stellar deployment manifest drift for ${network}.${contract}: table and pinned snapshot disagree.`,
      );
    }
  }
}
