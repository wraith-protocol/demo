import { useEvmWalletSession } from '@/hooks/useChainWalletSession';
import { useTransactionActivity } from '@/hooks/useTransactionActivity';
import { transactionBlockReason, beginTransactionActivity } from '@/lib/transactionActivity';
import { useState, useEffect } from 'react';
import {
  useAccount,
  useSignMessage,
  useWriteContract,
  useWaitForTransactionReceipt,
  useReadContract,
} from 'wagmi';
import { createWalletClient, createPublicClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  deriveStealthKeys,
  encodeStealthMetaAddress,
  fetchAnnouncements,
  scanAnnouncements,
  STEALTH_SIGNING_MESSAGE,
  SCHEME_ID,
  metaAddressToBytes,
  REGISTRY_ABI,
  getDeployment,
} from '@wraith-protocol/sdk/chains/evm';
import type { HexString, MatchedAnnouncement } from '@wraith-protocol/sdk/chains/evm';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useStealthKeys } from '@/context/StealthKeysContext';
import { trackEvent } from '@/lib/telemetry';
import { CopyButton } from '@/components/CopyButton';
import { horizenTxUrl, horizenAddrUrl } from '@/lib/explorer';
import { EmptyState } from '@/components/EmptyState';
import { PrivacyBadge } from '@/components/PrivacyBadge';
import { computePrivacyScore } from '@/lib/privacy-score';
import { useActivity } from '@/context/ActivityContext';
import { horizenTestnet } from '@/config';

function StealthRow({
  match,
  onWithdrawn,
}: {
  match: MatchedAnnouncement;
  onWithdrawn: (hash: string) => void;
}) {
  const { t } = useTranslation();
  const session = useEvmWalletSession([match]);
  const [balance, setBalance] = useState<string | null>(null);
  const [loadingBal, setLoadingBal] = useState(true);
  const [dest, setDest] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawHash, setWithdrawHash] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [showKey, setShowKey] = useState(false);

  const { upsert } = useActivity();

  useEffect(() => {
    const operation = session.capture();
    setBalance(null);
    setLoadingBal(true);
    (async () => {
      try {
        const client = createPublicClient({ chain: horizenTestnet, transport: http() });
        const bal = await client.getBalance({ address: match.stealthAddress as `0x${string}` });
        operation.assertCurrent();
        const balStr = (Number(bal) / 1e18).toFixed(6);
        setBalance(balStr);
        upsert({
          address: match.stealthAddress,
          chain: 'horizen',
          balance: balStr,
          scannedAt: Date.now(),
        });
      } catch {
        if (!operation.isCurrent()) return;
        setBalance('0');
      } finally {
        if (!operation.isCurrent()) return;
        setLoadingBal(false);
      }
    })();
  }, [session, match.stealthAddress, upsert]);

  const handleWithdraw = async () => {
    const operation = session.capture();
    const blocked = transactionBlockReason();
    if (blocked) {
      setError(blocked);
      return;
    }
    if (!dest) return;
    setError('');
    setWithdrawing(true);
    const finishTransaction = beginTransactionActivity('submitting');
    try {
      const account = privateKeyToAccount(match.stealthPrivateKey as `0x${string}`);
      const publicClient = createPublicClient({ chain: horizenTestnet, transport: http() });
      const walletClient = createWalletClient({
        account,
        chain: horizenTestnet,
        transport: http(),
      });

      const bal = await publicClient.getBalance({ address: account.address });
      if (bal === 0n) throw new Error('No balance');

      const gasEstimate = await publicClient.estimateGas({
        account,
        to: dest as `0x${string}`,
        value: 1n,
      });
      const gasPrice = await publicClient.getGasPrice();
      const gasCost = (gasEstimate * gasPrice * 150n) / 100n;
      const sendAmount = bal - gasCost;
      if (sendAmount <= 0n) throw new Error('Balance too low to cover gas');

      operation.assertCurrent();
      const hash = await walletClient.sendTransaction({
        to: dest as `0x${string}`,
        value: sendAmount,
        gas: gasEstimate,
      });

      operation.assertCurrent();
      setWithdrawHash(hash);
      trackEvent('withdraw');
      onWithdrawn(hash);
    } catch (err) {
      if (!operation.isCurrent()) return;
      setError(err instanceof Error ? err.message : t('common.transactionFailed'));
    } finally {
      finishTransaction();
      if (!operation.isCurrent()) return;
      setWithdrawing(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 border border-outline-variant bg-surface-container p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
            {t('common.stealthAddress')}
          </span>
          <div className="mt-0.5 flex items-center gap-2">
            <a
              href={horizenAddrUrl(match.stealthAddress)}
              target="_blank"
              rel="noopener noreferrer"
              className="block truncate font-mono text-xs text-primary underline"
            >
              {match.stealthAddress}
            </a>
            <CopyButton text={match.stealthAddress} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {loadingBal ? (
            <span className="font-mono text-xs text-outline">...</span>
          ) : balance && parseFloat(balance) > 0 ? (
            <>
              <PrivacyBadge
                score={computePrivacyScore({
                  reuseCount: 1,
                  balance: balance ?? '0',
                  transferTimestamps: [],
                })}
              />
              <span className="inline-block h-1.5 w-1.5 bg-tertiary"></span>
              <span className="font-heading text-lg font-bold text-on-surface">{balance} ETH</span>
            </>
          ) : (
            <span className="font-mono text-xs text-outline">{t('common.empty')}</span>
          )}
        </div>
      </div>

      {!withdrawHash && balance && parseFloat(balance) > 0 && (
        <div className="flex flex-col gap-1.5">
          <label className="font-mono text-[10px] uppercase tracking-widest text-outline">
            {t('common.withdrawTo')}
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={dest}
              onChange={(e) => setDest(e.target.value)}
              placeholder="Destination address (0x...)"
              className="h-10 flex-1 border border-outline-variant bg-surface px-3 font-mono text-xs text-primary placeholder:text-outline focus:border-primary"
            />
            <button
              onClick={handleWithdraw}
              disabled={!dest || withdrawing}
              className="h-10 bg-primary px-4 font-heading text-[10px] font-semibold uppercase tracking-widest text-surface transition-colors hover:brightness-110 disabled:opacity-30"
            >
              {withdrawing ? '...' : t('common.withdraw')}
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-xs text-error">{error}</p>}

      {withdrawHash && (
        <div className="flex items-center gap-2">
          <span className="inline-block h-1.5 w-1.5 bg-tertiary"></span>
          <span className="font-mono text-[10px] text-on-surface-variant">
            {t('common.withdrawn')} —{' '}
            <a
              href={horizenTxUrl(withdrawHash)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline"
            >
              {withdrawHash.slice(0, 14)}...
            </a>
          </span>
        </div>
      )}

      <div className="border-t border-outline-variant/30 pt-3">
        {!showKey ? (
          <button
            onClick={() => setShowKey(true)}
            className="font-mono text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-primary"
          >
            {t('common.revealPrivateKey')}
          </button>
        ) : (
          <div className="border border-error/20 bg-error/5 p-3">
            <div className="mb-1 flex items-center justify-between">
              <span className="font-mono text-[9px] font-semibold uppercase tracking-widest text-error">
                {t('common.stealthKey')}
              </span>
              <CopyButton text={match.stealthPrivateKey} />
            </div>
            <code className="break-all font-mono text-[11px] text-on-surface">
              {match.stealthPrivateKey}
            </code>
          </div>
        )}
      </div>
    </div>
  );
}

export function HorizenReceive() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isConnected, address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { evmKeys, evmMetaAddress, setEvmKeys, setEvmMetaAddress } = useStealthKeys();

  const session = useEvmWalletSession([evmKeys]);

  const [isDerivingKeys, setIsDerivingKeys] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [matched, setMatched] = useState<MatchedAnnouncement[]>([]);
  const [hasScanned, setHasScanned] = useState(false);
  const [error, setError] = useState('');

  const deployment = getDeployment('horizen');

  // Check if already registered on-chain
  const { data: registeredMeta, refetch: refetchRegistration } = useReadContract({
    address: deployment.contracts.registry as `0x${string}`,
    abi: REGISTRY_ABI,
    functionName: 'stealthMetaAddressOf',
    args: address ? [address, SCHEME_ID] : undefined,
    query: { enabled: !!address },
  });

  const isAlreadyRegistered =
    !!registeredMeta && registeredMeta !== '0x' && (registeredMeta as string).length > 2;

  // Registration tx
  const { writeContract, data: regHash, isPending: isRegPending } = useWriteContract();
  const { isLoading: isRegConfirming, isSuccess: isRegSuccess } = useWaitForTransactionReceipt({
    hash: regHash,
  });

  useTransactionActivity(isRegPending || isRegConfirming);

  // Refetch registration status after successful registration
  useEffect(() => {
    if (isRegSuccess) {
      refetchRegistration();
    }
  }, [isRegSuccess, refetchRegistration]);

  const registered = isAlreadyRegistered || isRegSuccess;

  useEffect(() => {
    setMatched([]);
    setHasScanned(false);
    setIsScanning(false);
    setIsDerivingKeys(false);
    setError('');
  }, [session]);

  const deriveKeys = async () => {
    const operation = session.capture();
    setIsDerivingKeys(true);
    setError('');
    try {
      const signature = await operation.run(() =>
        signMessageAsync({ message: STEALTH_SIGNING_MESSAGE }),
      );
      operation.assertCurrent();
      const derived = deriveStealthKeys(signature as HexString);
      setEvmKeys(derived);
      const meta = encodeStealthMetaAddress(derived.spendingPubKey, derived.viewingPubKey);
      setEvmMetaAddress(meta);
    } catch (err) {
      if (!operation.isCurrent()) return;
      setError(err instanceof Error ? err.message : t('common.keyDerivationFailed'));
    } finally {
      if (!operation.isCurrent()) return;
      setIsDerivingKeys(false);
    }
  };

  const registerOnChain = () => {
    const blocked = transactionBlockReason();
    if (blocked) {
      setError(blocked);
      return;
    }
    if (!evmMetaAddress) return;
    const metaBytes = metaAddressToBytes(evmMetaAddress);
    writeContract({
      address: deployment.contracts.registry as `0x${string}`,
      abi: REGISTRY_ABI,
      functionName: 'registerKeys',
      args: [SCHEME_ID, metaBytes as `0x${string}`],
    });
  };

  const scanPayments = async () => {
    const operation = session.capture();
    if (!evmKeys) return;
    setIsScanning(true);
    setError('');
    try {
      const announcements = await operation.run(() => fetchAnnouncements('horizen'));
      operation.assertCurrent();
      const results = scanAnnouncements(
        announcements,
        evmKeys.viewingKey,
        evmKeys.spendingPubKey,
        evmKeys.spendingKey,
      );
      setMatched(results);
      setHasScanned(true);
      trackEvent('scan_triggered');
    } catch (err) {
      if (!operation.isCurrent()) return;
      setError(err instanceof Error ? err.message : t('common.scanFailed'));
    } finally {
      if (!operation.isCurrent()) return;
      setIsScanning(false);
    }
  };

  if (!isConnected) {
    return (
      <section className="flex flex-col gap-3">
        <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
          {t('horizen.network')}
        </span>
        <h1 className="font-heading text-[28px] font-bold uppercase tracking-tight text-on-surface">
          {t('horizen.receiveTitle')}
        </h1>
        <p className="font-body text-sm leading-relaxed text-on-surface-variant">
          {t('horizen.receiveConnectPrompt')}
        </p>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
          {t('horizen.network')}
        </span>
        <h1 className="font-heading text-[28px] font-bold uppercase tracking-tight text-on-surface">
          {t('horizen.receiveTitle')}
        </h1>
        <p className="font-body text-sm leading-relaxed text-on-surface-variant">
          {t('horizen.receiveDescription')}
        </p>
      </div>

      {!evmKeys && (
        <div className="flex flex-col gap-4">
          <button
            data-tour="derive-keys"
            onClick={deriveKeys}
            disabled={isDerivingKeys}
            className="h-12 w-full bg-primary font-heading text-[13px] font-semibold uppercase tracking-widest text-surface transition-colors hover:brightness-110 disabled:opacity-30"
          >
            {isDerivingKeys ? t('common.signingInWallet') : t('common.deriveKeys')}
          </button>
          {error && <p className="text-sm text-error">{error}</p>}
        </div>
      )}

      {evmKeys && evmMetaAddress && (
        <>
          <div
            className="border border-outline-variant bg-surface-container p-5"
            data-tour="meta-address"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
                {t('common.yourStealthMetaAddress')}
              </span>
              <CopyButton text={evmMetaAddress} />
            </div>
            <code className="block break-all font-mono text-xs leading-relaxed text-primary">
              {evmMetaAddress}
            </code>
          </div>

          <div className="border border-outline-variant bg-surface-container p-5">
            <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
              {t('common.onChainRegistration')}
            </span>
            {registered ? (
              <div className="mt-3 flex items-center gap-2">
                <span className="inline-block h-1.5 w-1.5 bg-tertiary"></span>
                <span className="font-mono text-xs text-on-surface-variant">
                  {t('common.metaAddressRegistered')}
                  {regHash && (
                    <>
                      {' — '}
                      <a
                        href={horizenTxUrl(regHash)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary underline"
                      >
                        {regHash.slice(0, 14)}...
                      </a>
                    </>
                  )}
                </span>
              </div>
            ) : (
              <div className="mt-3">
                <p className="mb-3 font-body text-xs leading-relaxed text-on-surface-variant">
                  {t('common.registerMetaAddressHint')}
                </p>
                <button
                  onClick={registerOnChain}
                  disabled={isRegPending || isRegConfirming}
                  className="h-11 w-full border border-outline-variant font-heading text-[13px] font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright disabled:opacity-30"
                >
                  {isRegPending
                    ? t('common.confirmInWallet')
                    : isRegConfirming
                      ? t('common.confirming')
                      : t('common.registerOnChain')}
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between">
            <button
              data-tour="scan-payments"
              onClick={scanPayments}
              disabled={isScanning}
              className="h-12 bg-primary px-6 font-heading text-[13px] font-semibold uppercase tracking-widest text-surface transition-colors hover:brightness-110 disabled:opacity-30"
            >
              {isScanning ? t('common.scanning') : t('common.scanForPayments')}
            </button>
            {hasScanned && (
              <span className="font-mono text-xs text-on-surface-variant">
                {t('common.transfersFound', { count: matched.length })}
              </span>
            )}
          </div>

          {error && <p className="text-sm text-error">{error}</p>}

          {matched.length > 0 && (
            <div className="flex flex-col gap-4">
              {matched.map((m, i) => (
                <StealthRow key={i} match={m} onWithdrawn={() => {}} />
              ))}
            </div>
          )}

          {hasScanned && matched.length === 0 && (
            <EmptyState
              illustration={
                <svg
                  width="48"
                  height="48"
                  viewBox="0 0 48 48"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="16" cy="16" r="6" />
                  <circle cx="32" cy="16" r="6" />
                  <path d="M6 38c0-5.523 4.477-10 10-10" />
                  <path d="M42 38c0-5.523-4.477-10-10-10" />
                  <path d="M16 28c-5.523 0-10 4.477-10 10" strokeDasharray="2 2" />
                  <path d="M32 28c5.523 0 10 4.477 10 10" strokeDasharray="2 2" />
                  <line x1="16" y1="22" x2="16" y2="28" />
                  <line x1="32" y1="22" x2="32" y2="28" />
                </svg>
              }
              title={t('common.noTransfersFound')}
              description={t('common.noTransfersMatchedKeys')}
              primaryCTA={{ label: t('common.send'), onClick: () => navigate('/send') }}
            />
          )}
        </>
      )}
    </section>
  );
}
