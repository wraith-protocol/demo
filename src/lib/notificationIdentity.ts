import type { Chain } from '@/context/ChainContext';
import { getStellarNetworkConfig } from '@/lib/stellar/deployments';

export const NOTIFICATION_NETWORKS = [
  'horizen-testnet',
  'stellar-testnet',
  'stellar-futurenet',
  'stellar-public',
  'solana-devnet',
  'ckb-testnet',
] as const;

export type NotificationNetwork = (typeof NOTIFICATION_NETWORKS)[number];

export interface NotificationIdentity {
  owner: string;
  network: NotificationNetwork;
}

const stellarNetworkName = getStellarNetworkConfig().name;
export const STELLAR_NOTIFICATION_NETWORK: NotificationNetwork =
  stellarNetworkName === 'testnet'
    ? 'stellar-testnet'
    : stellarNetworkName === 'futurenet'
      ? 'stellar-futurenet'
      : 'stellar-public';

export function isNotificationNetwork(value: unknown): value is NotificationNetwork {
  return NOTIFICATION_NETWORKS.some((network) => network === value);
}

export function isNotificationIdentity(value: unknown): value is NotificationIdentity {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).owner === 'string' &&
    /^[a-f0-9]{64}$/.test((value as Record<string, unknown>).owner as string) &&
    isNotificationNetwork((value as Record<string, unknown>).network)
  );
}

const NETWORK_BY_CHAIN: Record<Chain, NotificationNetwork> = {
  horizen: 'horizen-testnet',
  stellar: STELLAR_NOTIFICATION_NETWORK,
  solana: 'solana-devnet',
  ckb: 'ckb-testnet',
};

export function notificationNetworkForChain(chain: Chain): NotificationNetwork {
  return NETWORK_BY_CHAIN[chain];
}

export async function hashNotificationOwner(metaAddress: string): Promise<string> {
  const bytes = new TextEncoder().encode(metaAddress);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
