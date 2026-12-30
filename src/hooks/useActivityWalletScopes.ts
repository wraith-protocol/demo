import { useEffect, useMemo, useState } from 'react';
import { ccc } from '@ckb-ccc/connector-react';
import { useAccount } from 'wagmi';
import { useWallet } from '@solana/wallet-adapter-react';
import { STELLAR_NETWORK, horizenTestnet } from '@/config';
import { useStellarWallet } from '@/context/StellarWalletContext';
import type { ActivityWalletScope } from '@/lib/activityScope';

export function useActivityWalletScopes(): ActivityWalletScope[] {
  const { address: evmAddress, chainId } = useAccount();
  const { publicKey: solanaPublicKey, connected: solanaConnected } = useWallet();
  const { address: stellarAddress, networkPassphrase } = useStellarWallet();
  const ckbSigner = ccc.useSigner();
  const [ckbWallet, setCkbWallet] = useState<{ signer: typeof ckbSigner; address: string } | null>(
    null,
  );
  const ckbAddress = ckbWallet?.signer === ckbSigner ? ckbWallet.address : null;

  useEffect(() => {
    let cancelled = false;
    setCkbWallet(null);
    if (!ckbSigner) return;

    ckbSigner
      .getRecommendedAddress()
      .then((address) => {
        if (!cancelled) setCkbWallet({ signer: ckbSigner, address });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.error('Unable to read the connected CKB wallet address', error);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [ckbSigner]);

  return useMemo(() => {
    const scopes: ActivityWalletScope[] = [];

    if (evmAddress && chainId === horizenTestnet.id) {
      scopes.push({
        chain: 'horizen',
        wallet: evmAddress.toLowerCase(),
        network: String(chainId),
      });
    }

    if (stellarAddress) {
      scopes.push({
        chain: 'stellar',
        wallet: stellarAddress,
        network: networkPassphrase ?? STELLAR_NETWORK.networkPassphrase,
      });
    }

    if (solanaConnected && solanaPublicKey) {
      scopes.push({
        chain: 'solana',
        wallet: solanaPublicKey.toBase58(),
        network: 'devnet',
      });
    }

    if (ckbAddress) {
      scopes.push({ chain: 'ckb', wallet: ckbAddress, network: 'testnet' });
    }

    return scopes;
  }, [
    evmAddress,
    chainId,
    stellarAddress,
    networkPassphrase,
    solanaConnected,
    solanaPublicKey,
    ckbAddress,
  ]);
}
