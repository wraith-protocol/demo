import { useEffect, useRef } from 'react';
import { useAccount, useConnectorClient, useSignMessage } from 'wagmi';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { ccc } from '@ckb-ccc/connector-react';
import {
  deriveStealthKeys,
  encodeStealthMetaAddress,
  STEALTH_SIGNING_MESSAGE,
} from '@wraith-protocol/sdk/chains/evm';
import type { HexString } from '@wraith-protocol/sdk/chains/evm';
import {
  deriveStealthKeys as deriveStellarKeys,
  encodeStealthMetaAddress as encodeStellarMeta,
  STEALTH_SIGNING_MESSAGE as STELLAR_SIGNING_MESSAGE,
} from '@wraith-protocol/sdk/chains/stellar';
import {
  deriveStealthKeys as deriveSolanaKeys,
  encodeStealthMetaAddress as encodeSolanaMeta,
  STEALTH_SIGNING_MESSAGE as SOLANA_SIGNING_MESSAGE,
} from '@wraith-protocol/sdk/chains/solana';
import {
  deriveStealthKeys as deriveCkbKeys,
  encodeStealthMetaAddress as encodeCkbMeta,
  STEALTH_SIGNING_MESSAGE as CKB_SIGNING_MESSAGE,
} from '@wraith-protocol/sdk/chains/ckb';
import type { HexString as CkbHexString } from '@wraith-protocol/sdk/chains/ckb';
import { useStealthKeys } from '@/context/StealthKeysContext';
import { useStellarWallet } from '@/context/StellarWalletContext';
import { useChain } from '@/context/ChainContext';
import { useWalletSession, type WalletOperation } from '@/hooks/useWalletSession';

function useAutoSign(
  session: ReturnType<typeof useWalletSession>,
  connected: boolean,
  hasKeys: boolean,
  clear: () => void,
  derive: (operation: WalletOperation) => Promise<void>,
) {
  const prompted = useRef<typeof session | null>(null);
  useEffect(() => clear(), [session, clear]);
  useEffect(() => {
    if (!connected || hasKeys || prompted.current === session) return;
    const operation = session.capture();
    const timer = setTimeout(() => {
      if (!operation.isCurrent()) return;
      prompted.current = session;
      void derive(operation).catch(() => {
        // A rejected or obsolete request must never restore keys or prompt in a loop.
      });
    }, 500);
    return () => clearTimeout(timer);
    // Wallet/signing dependencies are represented by session; unrelated renders
    // must not cancel an outstanding approval or create another wallet prompt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, connected, hasKeys]);
}

function HorizenAutoSign() {
  const { isConnected, address, chainId, connector } = useAccount();
  const { data: connectorClient } = useConnectorClient();
  const { signMessageAsync } = useSignMessage();
  const { evmKeys, setEvmKeys, setEvmMetaAddress, clearEvm } = useStealthKeys();
  const session = useWalletSession([
    isConnected,
    address,
    chainId,
    connector,
    connectorClient,
    signMessageAsync,
  ]);
  useAutoSign(
    session,
    !!(isConnected && address && connectorClient),
    !!evmKeys,
    clearEvm,
    async (operation) => {
      const signature = await operation.run(() =>
        signMessageAsync({ message: STEALTH_SIGNING_MESSAGE }),
      );
      operation.assertCurrent();
      const keys = deriveStealthKeys(signature as HexString);
      setEvmKeys(keys);
      setEvmMetaAddress(encodeStealthMetaAddress(keys.spendingPubKey, keys.viewingPubKey));
    },
  );
  return null;
}

function StellarAutoSign() {
  const { isConnected, address, signMessage, isNetworkMismatch, freighterNetwork } =
    useStellarWallet();
  const { stellarKeys, setStellarKeys, setStellarMetaAddress, clearStellar } = useStealthKeys();
  const session = useWalletSession([
    isConnected,
    address,
    isNetworkMismatch,
    freighterNetwork,
    signMessage,
  ]);
  useAutoSign(
    session,
    !!(isConnected && address && !isNetworkMismatch),
    !!stellarKeys,
    clearStellar,
    async (operation) => {
      const signature = await operation.run(() => signMessage(STELLAR_SIGNING_MESSAGE));
      operation.assertCurrent();
      const keys = deriveStellarKeys(signature);
      setStellarKeys(keys);
      setStellarMetaAddress(encodeStellarMeta(keys.spendingPubKey, keys.viewingPubKey));
    },
  );
  return null;
}

function SolanaAutoSign() {
  const { connected, publicKey, signMessage, wallet } = useWallet();
  const { connection } = useConnection();
  const { solanaKeys, setSolanaKeys, setSolanaMetaAddress, clearSolana } = useStealthKeys();
  const session = useWalletSession([
    connected,
    publicKey?.toBase58(),
    wallet?.adapter,
    signMessage,
    connection,
  ]);
  useAutoSign(
    session,
    !!(connected && publicKey && signMessage),
    !!solanaKeys,
    clearSolana,
    async (operation) => {
      const signature = await operation.run(() =>
        signMessage!(new TextEncoder().encode(SOLANA_SIGNING_MESSAGE)),
      );
      operation.assertCurrent();
      const keys = deriveSolanaKeys(signature);
      setSolanaKeys(keys);
      setSolanaMetaAddress(encodeSolanaMeta(keys.spendingPubKey, keys.viewingPubKey));
    },
  );
  return null;
}

function CkbAutoSign() {
  const { wallet, client, signerInfo } = ccc.useCcc();
  const signer = ccc.useSigner();
  const { ckbKeys, setCkbKeys, setCkbMetaAddress, clearCkb } = useStealthKeys();
  const session = useWalletSession([wallet, client, signerInfo, signer, signer?.client]);
  useAutoSign(session, !!(wallet && signer), !!ckbKeys, clearCkb, async (operation) => {
    const account = await operation.run(() => signer!.getRecommendedAddress());
    const sig = await operation.run(() => signer!.signMessageRaw(CKB_SIGNING_MESSAGE));
    const currentAccount = await operation.run(() => signer!.getRecommendedAddress());
    if (currentAccount !== account) return;
    const sigStr = typeof sig === 'string' ? sig : `0x${Buffer.from(sig).toString('hex')}`;
    const sigHex = sigStr.startsWith('0x') ? sigStr : `0x${sigStr}`;
    operation.assertCurrent();
    const keys = deriveCkbKeys(sigHex as CkbHexString);
    setCkbKeys(keys);
    setCkbMetaAddress(encodeCkbMeta(keys.spendingPubKey, keys.viewingPubKey));
  });
  return null;
}

export function AutoSign() {
  const { chain } = useChain();

  return (
    <>
      {chain === 'horizen' && <HorizenAutoSign />}
      {chain === 'stellar' && <StellarAutoSign />}
      {chain === 'solana' && <SolanaAutoSign />}
      {chain === 'ckb' && <CkbAutoSign />}
    </>
  );
}
