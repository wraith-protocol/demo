import { useAccount, useConnectorClient } from 'wagmi';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { ccc } from '@ckb-ccc/connector-react';
import { useStellarWallet } from '@/context/StellarWalletContext';
import { useWalletSession } from './useWalletSession';

export function useEvmWalletSession(extra: readonly unknown[] = []) {
  const { isConnected, address, chainId, connector } = useAccount();
  const { data: client } = useConnectorClient();
  return useWalletSession([isConnected, address, chainId, connector, client, ...extra]);
}

export function useStellarWalletSession(extra: readonly unknown[] = []) {
  const {
    address,
    isConnected,
    isNetworkMismatch,
    freighterNetwork,
    signMessage,
    signTransaction,
  } = useStellarWallet();
  return useWalletSession([
    address,
    isConnected,
    isNetworkMismatch,
    freighterNetwork,
    signMessage,
    signTransaction,
    ...extra,
  ]);
}

export function useSolanaWalletSession(extra: readonly unknown[] = []) {
  const { connected, publicKey, wallet, signMessage, signTransaction } = useWallet();
  const { connection } = useConnection();
  return useWalletSession([
    connected,
    publicKey?.toBase58(),
    wallet?.adapter,
    signMessage,
    signTransaction,
    connection,
    ...extra,
  ]);
}

export function useCkbWalletSession(extra: readonly unknown[] = []) {
  const { wallet, client, signerInfo } = ccc.useCcc();
  const signer = ccc.useSigner();
  return useWalletSession([wallet, client, signerInfo, signer, signer?.client, ...extra]);
}
