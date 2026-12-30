import { STELLAR_NETWORK, horizenTestnet } from '@/config';
import type { ActivityEntry } from '@/stores/activityStore';

export type ActivityChain = 'horizen' | 'stellar' | 'solana' | 'ckb';

export interface ActivityWalletScope {
  chain: ActivityChain;
  wallet: string;
  network: string;
}

const DEFAULT_NETWORKS: Record<ActivityChain, string> = {
  horizen: String(horizenTestnet.id),
  stellar: STELLAR_NETWORK.networkPassphrase,
  solana: 'devnet',
  ckb: 'testnet',
};

export function activityNetwork(entry: ActivityEntry): string {
  if (entry.network) return entry.network;
  return DEFAULT_NETWORKS[entry.chain as ActivityChain] ?? '';
}

export function filterActivityByScopes(
  entries: ActivityEntry[],
  scopes: ActivityWalletScope[],
): ActivityEntry[] {
  return entries.filter((entry) =>
    scopes.some(
      (scope) =>
        scope.chain === entry.chain &&
        scope.wallet === entry.wallet &&
        scope.network === activityNetwork(entry),
    ),
  );
}
