import { useStellarWalletSession } from '@/hooks/useChainWalletSession';
import { useSendDraft } from '@/hooks/useSendDraft';
import { transactionBlockReason, beginTransactionActivity } from '@/lib/transactionActivity';
import { NetworkMismatchModal } from '@/components/NetworkMismatchModal';
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useSearchParams } from 'react-router-dom';
import { QrReader } from 'react-qr-reader';
import {
  TransactionBuilder,
  Account,
  Contract,
  xdr,
  nativeToScVal,
  Address,
  Operation,
  Memo,
} from '@stellar/stellar-sdk';
import {
  generateStealthAddress,
  decodeStealthMetaAddress,
  SCHEME_ID,
} from '@wraith-protocol/sdk/chains/stellar';
import { useTranslation } from 'react-i18next';
import { isVolatileStorageMode } from '@/lib/storageResilience';
import { useStellarWallet } from '@/context/StellarWalletContext';
import { useContacts } from '@/store/contactsStore';
import { useNameHistory } from '@/store/nameHistoryStore';
import { STELLAR_NETWORK } from '@/config';
import { getStellarContractId } from '@/lib/stellar/deployments';
import { CopyButton } from '@/components/CopyButton';
import { AssetPicker } from '@/components/AssetPicker';
import { trackEvent } from '@/lib/telemetry';
import type { StellarAssetKey } from '@/lib/stellar/assets';
import { getAssetByKey, STELLAR_ASSETS } from '@/lib/stellar/assets';
import { checkAssetTrustline } from '@/lib/stellar/buildSendStellarAsset';
import { fetchWithRetry, withRetry, RetryExhaustedError } from '@/lib/stellar/retry';
import { StellarLink } from '@/components/StellarLink';
import {
  type StellarSendSimulationState,
  emptyStellarSendSimulation,
  simulateStellarSendAnnouncement,
} from '@/lib/stellarSimulation';
import { STELLAR_ANNOUNCER_CONTRACT } from '@/lib/stellar/constants';
import {
  assertStellarTransactionIntent,
  buildStellarSendIntent,
  describeIntent,
  fingerprintIntent,
  verifyStellarSignedTransaction,
} from '@/lib/txIntent';
import { useActivityStore } from '@/stores/activityStore';
import { useOfflineQueueStore } from '@/stores/offlineQueueStore';
import {
  broadcastStellarTransaction,
  getSubmissionRecord,
  releaseSubmissionDraft,
  reserveSubmissionOperationId,
  submitStellarTransactionOnce,
  TransactionSubmissionUnknownError,
} from '@/lib/submissionIdempotency';
import { ExpiringNamesBanner } from '@/components/ExpiringNamesBanner';
import { decodeQrImage, isCameraUnavailableError, parseStellarQrPayload } from '@/utils/qr';
import {
  STELLAR_BASE_FEE_XLM,
  STELLAR_BASE_RESERVE_XLM,
  buildAnnouncementTransaction,
  buildPaymentTransaction,
  formatAsset,
  getMinAmount,
  validateAmount,
  validateMetaAddress,
} from '@/lib/stellar/sendTransactionBuilder';

const ANNOUNCER_CONTRACT = STELLAR_ANNOUNCER_CONTRACT;

type HorizonBalance = {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
};

type HorizonAccount = {
  sequence: string;
  balances?: HorizonBalance[];
};

export function StellarSend() {
  const { t } = useTranslation();
  const session = useStellarWalletSession();
  const [searchParams] = useSearchParams();
  const paramTo = searchParams.get('to');
  const paramAmount = searchParams.get('amount');
  const paramMemo = searchParams.get('memo');
  const paramExp = searchParams.get('exp');
  const paramAsset = searchParams.get('asset');
  const paramOperationId = searchParams.get('operationId');
  const initialAssetKey = STELLAR_ASSETS.find((asset) => asset.key === paramAsset)?.key ?? 'XLM';

  const { address, isConnected, signTransaction, isNetworkMismatch } = useStellarWallet();
  const addActivity = useActivityStore((state) => state.addEntry);
  const updateActivity = useActivityStore((state) => state.updateStatus);
  const [recipient, setRecipient] = useSendDraft<string>('stellar:recipient', paramTo || '');
  const [amount, setAmount] = useSendDraft<string>('stellar:amount', paramAmount || '');
  const [assetKey, setAssetKey] = useSendDraft<StellarAssetKey>(
    'stellar:assetKey',
    initialAssetKey,
  );
  const [allBalances, setAllBalances] = useState<Record<string, string>>({});
  const [memo, setMemo] = useSendDraft<string>('stellar:memo', paramMemo || '');
  const { isKnownAddress, addContact } = useContacts();
  const { isKnownRecipient, addToHistory } = useNameHistory();
  const [error, setError] = useState('');
  // Wave 9 (#184): confirmation that the send was queued while offline.
  const [queuedOffline, setQueuedOffline] = useState(false);
  const [showNetworkModal, setShowNetworkModal] = useState(false);
  const [, setTouched] = useState({ recipient: false, amount: false });
  const [, setSubmitAttempted] = useState(false);

  const [isScanningQR, setIsScanningQR] = useState(false);
  const [scannerError, setScannerError] = useState('');
  const [cameraUnavailable, setCameraUnavailable] = useState(false);
  const [isDecodingQrImage, setIsDecodingQrImage] = useState(false);
  const closeScannerRef = useRef<HTMLButtonElement>(null);
  const qrImageInputRef = useRef<HTMLInputElement>(null);
  // Ref for the "Scan QR" trigger button — focus returns here when scanner closes.
  const scanQrTriggerRef = useRef<HTMLButtonElement>(null);
  // Ref for the scanner dialog container — used by the focus trap.
  const scannerContainerRef = useRef<HTMLDivElement>(null);

  // Focus trap for the QR scanner dialog.
  useFocusTrap({
    isActive: isScanningQR,
    containerRef: scannerContainerRef,
    initialFocusRef: closeScannerRef,
    triggerRef: scanQrTriggerRef,
  });

  // Escape key + Space/U keyboard shortcuts for the QR scanner dialog.
  useEffect(() => {
    if (isScanningQR) {
      setScannerError('');

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setIsScanningQR(false);
          return;
        }
        // Space toggles camera on/off (prevent default page scroll).
        if (e.key === ' ' || e.code === 'Space') {
          e.preventDefault();
          setCameraUnavailable((prev) => !prev);
          return;
        }
        // U triggers the upload-fallback file picker.
        if (e.key === 'u' || e.key === 'U') {
          e.preventDefault();
          qrImageInputRef.current?.click();
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => {
        window.removeEventListener('keydown', handleKeyDown);
      };
    }
  }, [isScanningQR]);

  const applyQrPayload = useCallback((text: string, source: 'camera' | 'image' = 'camera') => {
    try {
      const payload = parseStellarQrPayload(text);
      setRecipient(payload.metaAddress);
      if (payload.amount) setAmount(payload.amount);
      if (payload.memo) setMemo(payload.memo);
      setTouched((previous) => ({ ...previous, recipient: true }));
      setScannerError('');
      setIsScanningQR(false);
      // Wave 9 (#184): persist scans captured while offline so the intent
      // survives reloads; reconciliation revalidates it on reconnect.
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const queued = useOfflineQueueStore.getState().enqueueScanSession({
          source,
          rawText: text,
          parsed: {
            metaAddress: payload.metaAddress,
            ...(payload.amount ? { amount: payload.amount } : {}),
            ...(payload.memo ? { memo: payload.memo } : {}),
          },
          capturedAt: Date.now(),
        });
        if (!queued) {
          setScannerError(
            isVolatileStorageMode()
              ? 'Browser storage is unavailable, so this scan could not be safely persisted. You can still review it now, but it will not survive reload.'
              : 'Offline queue is full — reconnect or discard queued items to save new scans.',
          );
        }
      }
    } catch (scanError) {
      setScannerError(
        scanError instanceof Error ? scanError.message : 'This QR code could not be read.',
      );
    }
  }, []);

  const handleScanResult = useCallback(
    (result: any, scanError: any) => {
      const text = result?.getText?.() ?? result?.text;
      if (text) {
        applyQrPayload(text);
        return;
      }

      if (isCameraUnavailableError(scanError)) {
        setCameraUnavailable(true);
        setScannerError('Camera access is unavailable. Choose a saved QR image to continue.');
      }
    },
    [applyQrPayload],
  );

  const openQrScanner = () => {
    setScannerError('');
    setCameraUnavailable(false);
    setIsScanningQR(true);
  };

  const handleQrImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setIsDecodingQrImage(true);
    setScannerError('');
    try {
      applyQrPayload(await decodeQrImage(file), 'image');
    } catch (scanError) {
      setScannerError(
        scanError instanceof Error ? scanError.message : 'This QR image could not be read.',
      );
    } finally {
      setIsDecodingQrImage(false);
      event.target.value = '';
    }
  };

  const [sourceBalance, setSourceBalance] = useState<number | null>(null);
  const [isBalanceLoading, setIsBalanceLoading] = useState(false);
  const [balanceLookupError, setBalanceLookupError] = useState('');
  const [isPending, setIsPending] = useState(false);
  const [isExpired, setIsExpired] = useState(false);
  const [, setRetryStatus] = useState('');
  const [simulation, setSimulation] = useState<StellarSendSimulationState>(
    emptyStellarSendSimulation(),
  );

  useEffect(() => {
    if (paramExp) {
      const expSecs = parseInt(paramExp, 10);
      if (!isNaN(expSecs) && expSecs * 1000 < Date.now()) {
        setIsExpired(true);
        setError('This payment link has expired');
      }
    }
  }, [paramExp]);

  // Wave 9 (#184): a payment link opened while offline is a scan captured
  // offline — persist it once so the intent survives reloads.
  const paymentLinkQueuedRef = useRef(false);
  useEffect(() => {
    if (paymentLinkQueuedRef.current) return;
    if (!paramTo) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      paymentLinkQueuedRef.current = true;
      useOfflineQueueStore.getState().enqueueScanSession({
        source: 'payment-link',
        rawText: typeof window !== 'undefined' ? window.location.href : `?to=${paramTo}`,
        parsed: {
          metaAddress: paramTo,
          ...(paramAmount ? { amount: paramAmount } : {}),
          ...(paramMemo ? { memo: paramMemo } : {}),
        },
        capturedAt: Date.now(),
      });
    }
  }, [paramTo, paramAmount, paramMemo]);

  const [showUnknownWarning, setShowUnknownWarning] = useState(false);
  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [contactName, setContactName] = useState('');
  const [stealthResult, setStealthResult] = useState<{
    stealthAddress: string;
    ephemeralPubKey: Uint8Array;
    viewTag: number;
  } | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [isSuccess, setIsSuccess] = useState(false);
  const operationIdOverrideRef = useRef<string | null>(paramOperationId);
  const submissionDraftRef = useRef<{ draft: string; operationId: string } | null>(null);
  const simulationTimeoutRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);

  const [trustlineMissing, setTrustlineMissing] = useState(false);
  const [trustlineCheckDone, setTrustlineCheckDone] = useState(false);

  const metaAddress = recipient.trim();
  const amountValue = amount.trim();

  const recipientError = useMemo(() => validateMetaAddress(metaAddress), [metaAddress]);
  const amountError = useMemo(() => validateAmount(amountValue, assetKey), [amountValue, assetKey]);
  const parsedAmount = amountError ? null : Number(amountValue);
  const requiredBalance =
    parsedAmount === null
      ? null
      : assetKey === 'XLM'
        ? parsedAmount + STELLAR_BASE_FEE_XLM + STELLAR_BASE_RESERVE_XLM
        : parsedAmount;
  const isAwaitingBalance =
    !!address && !amountError && !!amountValue && sourceBalance === null && !balanceLookupError;
  const balanceError =
    requiredBalance !== null && sourceBalance !== null && requiredBalance > sourceBalance
      ? `Insufficient ${assetKey} (you have ${formatAsset(sourceBalance, assetKey)}, need ${formatAsset(requiredBalance, assetKey)})`
      : '';
  const trustlineError =
    assetKey !== 'XLM' && trustlineCheckDone && trustlineMissing
      ? `Recipient lacks a ${assetKey} trustline. Ask them to add a trustline for ${assetKey}.`
      : '';
  const trustlineWarning =
    assetKey !== 'XLM' && trustlineCheckDone && trustlineMissing
      ? `This recipient may not have a ${assetKey} trustline. The payment may fail if they cannot receive this asset.`
      : '';
  const balanceEntries: Array<{
    key: string;
    code: string;
    issuer?: string;
    balance: string;
    isKnown: boolean;
    isNative: boolean;
  }> = useMemo(() => {
    const knownAssetKeys = new Set<string>(STELLAR_ASSETS.map((a) => a.key));
    const entries: Array<{
      key: string;
      code: string;
      issuer?: string;
      balance: string;
      isKnown: boolean;
      isNative: boolean;
    }> = [];
    let hasXlm = false;
    for (const [key, bal] of Object.entries(allBalances)) {
      if (key === 'XLM') {
        hasXlm = true;
        entries.push({ key, code: 'XLM', balance: bal, isKnown: true, isNative: true });
      } else {
        const colonIdx = key.indexOf(':');
        const code = colonIdx >= 0 ? key.slice(0, colonIdx) : key;
        const issuer = colonIdx >= 0 ? key.slice(colonIdx + 1) : undefined;
        if (!knownAssetKeys.has(code)) continue;
        entries.push({ key, code, issuer, balance: bal, isKnown: true, isNative: false });
      }
    }
    if (!hasXlm) {
      entries.unshift({ key: 'XLM', code: 'XLM', balance: '0', isKnown: true, isNative: true });
    }
    entries.sort((a, b) => {
      if (a.isNative) return -1;
      if (b.isNative) return 1;
      return parseFloat(b.balance) - parseFloat(a.balance);
    });
    return entries;
  }, [allBalances]);
  const validationError =
    recipientError || amountError || balanceLookupError || balanceError || trustlineError;
  const simulationMatchesForm =
    simulation.status === 'success' &&
    simulation.intent.account === address &&
    simulation.intent.network === STELLAR_NETWORK.networkPassphrase &&
    simulation.intent.extra.metaAddress === metaAddress &&
    simulation.intent.amount === amountValue &&
    simulation.intent.asset === assetKey &&
    simulation.intent.memo === (memo.trim() ? memo.trim() : null);
  const canSubmit =
    !!address &&
    !!metaAddress &&
    !!amountValue &&
    !validationError &&
    !isAwaitingBalance &&
    !isBalanceLoading &&
    !isPending &&
    !isExpired &&
    simulationMatchesForm;

  useEffect(() => {
    const operation = session.capture();
    let active = true;
    if (simulationTimeoutRef.current) {
      globalThis.clearTimeout(simulationTimeoutRef.current);
    }

    if (!address || !metaAddress || validationError || isPending || isExpired) {
      setSimulation(emptyStellarSendSimulation());
      return;
    }

    setSimulation({
      status: 'loading',
      error: '',
      fee: null,
      returnValue: null,
      events: [],
      intent: null,
    });

    simulationTimeoutRef.current = globalThis.setTimeout(async () => {
      if (transactionBlockReason()) return;
      const finishSimulation = beginTransactionActivity('simulating');
      try {
        const result = await simulateStellarSendAnnouncement(
          {
            address,
            recipient: metaAddress,
            amount: amountValue,
            asset: assetKey,
            memo,
          },
          {
            onRetry: (attempt: number, _: unknown, err: unknown) => {
              if (!active || !operation.isCurrent()) return;
              const msg = err instanceof Error ? err.message : '';
              setRetryStatus(`Retrying (${attempt}/3)…${msg ? ` (${msg})` : ''}`);
            },
          },
        );
        if (!active || !operation.isCurrent()) return;
        setRetryStatus('');
        setSimulation({
          status: 'success',
          error: '',
          fee: result.fee,
          returnValue: result.returnValue,
          events: result.events,
          intent: result.intent,
        });
      } catch (err) {
        if (!active || !operation.isCurrent()) return;
        setRetryStatus('');
        if (!active || (err instanceof DOMException && err.name === 'AbortError')) return;
        setSimulation({
          status: 'error',
          error: err instanceof Error ? err.message : 'Simulation failed',
          fee: null,
          returnValue: null,
          events: [],
          intent: null,
        });
      } finally {
        finishSimulation();
      }
    }, 500);

    return () => {
      active = false;
      if (simulationTimeoutRef.current) {
        globalThis.clearTimeout(simulationTimeoutRef.current);
      }
    };
  }, [
    session,
    address,
    metaAddress,
    amountValue,
    assetKey,
    memo,
    validationError,
    isPending,
    isExpired,
  ]);

  useEffect(() => {
    const operation = session.capture();
    setAllBalances({});
    setSourceBalance(null);
    setBalanceLookupError('');

    if (!address || amountError || !amountValue) {
      setIsBalanceLoading(false);
      return;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      setIsBalanceLoading(true);

      try {
        const accountRes = await fetchWithRetry(
          `${STELLAR_NETWORK.horizonUrl}/accounts/${address}`,
          { signal: controller.signal },
          {
            signal: controller.signal,
            onRetry: (attempt: number) => {
              if (!controller.signal.aborted && operation.isCurrent())
                setRetryStatus(`Retrying (${attempt}/3)…`);
            },
          },
        );
        if (controller.signal.aborted || !operation.isCurrent()) return;
        setRetryStatus('');
        if (!accountRes.ok) throw new Error('Failed to load sender account');

        const accountData = (await accountRes.json()) as HorizonAccount;
        if (controller.signal.aborted || !operation.isCurrent()) return;
        const balances = accountData.balances || [];

        // Build all-balances map for the asset picker
        const balanceMap: Record<string, string> = {};
        for (const b of balances) {
          if (b.asset_type === 'native') {
            balanceMap['XLM'] = b.balance;
          } else if (b.asset_code && b.asset_issuer) {
            balanceMap[`${b.asset_code}:${b.asset_issuer}`] = b.balance;
          }
        }
        setAllBalances(balanceMap);

        // Single-asset balance for validation
        const assetInfo = getAssetByKey(assetKey);
        let parsedBalance: number;
        if (assetInfo.isNative) {
          const nativeBalance = balances.find((bal) => bal.asset_type === 'native');
          parsedBalance = Number(nativeBalance?.balance);
        } else {
          const assetBalance = balances.find(
            (bal) =>
              bal.asset_code === assetInfo.key &&
              bal.asset_issuer === (assetInfo.toAsset() as any).getIssuer(),
          );
          parsedBalance = Number(assetBalance?.balance || 0);
        }
        if (!Number.isFinite(parsedBalance)) throw new Error(`Failed to read ${assetKey} balance`);

        setSourceBalance(parsedBalance);
      } catch (err) {
        if (!operation.isCurrent()) return;
        setRetryStatus('');
        if (!controller.signal.aborted) {
          setBalanceLookupError(
            err instanceof RetryExhaustedError
              ? err.message
              : err instanceof Error
                ? err.message
                : `Failed to check ${assetKey} balance`,
          );
        }
      } finally {
        if (!controller.signal.aborted && operation.isCurrent()) {
          setIsBalanceLoading(false);
        }
      }
    }, 500);

    return () => {
      controller.abort();
      globalThis.clearTimeout(timeout);
    };
  }, [session, address, amountError, amountValue, assetKey]);

  const assetInfo = getAssetByKey(assetKey);

  useEffect(() => {
    setTrustlineMissing(false);
    setTrustlineCheckDone(false);

    if (!metaAddress || recipientError || assetKey === 'XLM') {
      if (assetKey === 'XLM') {
        setTrustlineCheckDone(true);
      }
      return;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      try {
        const decoded = decodeStealthMetaAddress(metaAddress);
        const result = generateStealthAddress(decoded.spendingPubKey, decoded.viewingPubKey);
        const hasTrustline = await checkAssetTrustline(result.stealthAddress, assetKey);
        if (!controller.signal.aborted) {
          setTrustlineMissing(!hasTrustline);
          setTrustlineCheckDone(true);
        }
      } catch {
        if (!controller.signal.aborted) {
          setTrustlineCheckDone(true);
        }
      }
    }, 800);

    return () => {
      controller.abort();
      globalThis.clearTimeout(timeout);
    };
  }, [metaAddress, assetKey, recipientError]);

  // Check if recipient is known when it changes
  const isUnknownRecipient =
    recipient && !isKnownAddress(recipient) && !isKnownRecipient(recipient);

  useEffect(() => {
    setStealthResult(null);
    setTxHash(null);
    setIsSuccess(false);
    setIsPending(false);
    setRetryStatus('');
  }, [session]);

  const handleSend = useCallback(async () => {
    const operation = session.capture();
    const blocked = transactionBlockReason();
    if (blocked) {
      setError(blocked);
      return;
    }
    setSubmitAttempted(true);
    setTouched({ recipient: true, amount: true });

    if (!address) {
      setError(t('common.walletNotConnected'));
      return;
    }

    if (isNetworkMismatch) {
      setShowNetworkModal(true);
      return;
    }

    // Wave 9 (#184): offline sends become persisted payment intents instead
    // of failed network calls. Local format checks still apply; balance and
    // trustline checks need a connection and run at review time. Signing
    // stays an explicit user action after reconnect.
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const offlineRecipientError = validateMetaAddress(recipient.trim());
      const offlineAmountError = validateAmount(amount.trim(), assetKey);
      if (offlineRecipientError || offlineAmountError) {
        setError(offlineRecipientError || offlineAmountError || 'Enter valid send details');
        return;
      }
      const expSecs = paramExp ? parseInt(paramExp, 10) : NaN;
      const draft = JSON.stringify({
        chain: 'stellar',
        wallet: address,
        recipient: recipient.trim(),
        amount: amount.trim(),
        asset: assetKey,
        memo: memo.trim(),
      });
      let operationId: string;
      try {
        operationId = await reserveSubmissionOperationId(draft, operationIdOverrideRef.current);
        operation.assertCurrent();
        submissionDraftRef.current = { draft, operationId };
      } catch (storageError) {
        if (!operation.isCurrent()) return;
        setError(
          storageError instanceof Error ? storageError.message : 'Could not save operation ID.',
        );
        return;
      }
      const queued = useOfflineQueueStore.getState().enqueuePaymentIntent({
        operationId,
        chain: 'stellar',
        recipient: recipient.trim(),
        amount: amount.trim(),
        asset: assetKey,
        ...(memo.trim() ? { memo: memo.trim() } : {}),
        ...(Number.isFinite(expSecs) ? { expiresAt: expSecs * 1000 } : {}),
        source: paramTo ? 'payment-link' : 'form',
      });
      if (!queued) {
        setError(
          isVolatileStorageMode()
            ? 'Browser storage is unavailable, so this pending payment could not be safely persisted. Reconnect storage or retry when persistence is available.'
            : 'Offline queue is full — reconnect or discard queued items, then try again.',
        );
        return;
      }
      setError('');
      setQueuedOffline(true);
      return;
    }
    setQueuedOffline(false);

    if (!canSubmit) {
      setError(validationError || 'Enter valid send details');
      return;
    }

    setError('');
    const finishTransaction = beginTransactionActivity('submitting');
    setIsPending(true);
    setRetryStatus('');
    let txHashHex = '';
    let signedXdr = '';
    let operationId = '';
    const draft = JSON.stringify({
      chain: 'stellar',
      wallet: address,
      recipient: recipient.trim(),
      amount: amount.trim(),
      asset: assetKey,
      memo: memo.trim(),
    });

    const onRetry = (attempt: number) => {
      if (operation.isCurrent()) setRetryStatus(`Retrying (${attempt}/3)…`);
    };

    try {
      operationId = await reserveSubmissionOperationId(draft, operationIdOverrideRef.current);
      operation.assertCurrent();
      submissionDraftRef.current = { draft, operationId };
      const metaAddress = recipient;
      if (!metaAddress.startsWith('st:xlm:')) {
        setError(t('stellar.validMetaAddressError'));
        setIsPending(false);
        return;
      }

      if (simulation.status !== 'success') {
        setError('Wait for a successful simulation before signing this transfer.');
        setIsPending(false);
        return;
      }

      const result = {
        stealthAddress: simulation.intent.recipient,
        ephemeralPubKey: Uint8Array.from(
          Buffer.from(simulation.intent.extra.ephemeralPubKey, 'hex'),
        ),
        viewTag: Number(simulation.intent.extra.viewTag),
      };
      setStealthResult(result);
      trackEvent('send_submitted');

      const horizonUrl = STELLAR_NETWORK.horizonUrl;
      const networkPassphrase = STELLAR_NETWORK.networkPassphrase;
      const currentAssetInfo = getAssetByKey(assetKey);
      const sendAsset = currentAssetInfo.toAsset();

      const accountRes = await fetchWithRetry(`${horizonUrl}/accounts/${address}`, {}, { onRetry });
      operation.assertCurrent();
      setRetryStatus('');
      if (!accountRes.ok) throw new Error('Failed to load sender account');
      const accountData = (await accountRes.json()) as HorizonAccount;
      const sourceAccount = new Account(address, accountData.sequence);

      let stealthExists = false;
      try {
        const stealthCheckRes = await fetchWithRetry(
          `${horizonUrl}/accounts/${result.stealthAddress}`,
          {},
          { onRetry },
        );
        stealthExists = stealthCheckRes.ok;
      } catch {
        // Transient network error on existence check — assume not created yet
      } finally {
        if (operation.isCurrent()) setRetryStatus('');
      }

      operation.assertCurrent();
      const classicTx = buildPaymentTransaction({
        sourceAccount,
        destination: result.stealthAddress,
        asset: sendAsset,
        amount: amountValue,
        isNative: currentAssetInfo.isNative,
        destinationExists: stealthExists,
        networkPassphrase,
        memo,
      });

      const intent = buildStellarSendIntent({
        address,
        metaAddress,
        stealthAddress: result.stealthAddress,
        amount: amountValue,
        asset: assetKey,
        memo,
        sequence: accountData.sequence,
        operation: stealthExists
          ? 'payment'
          : currentAssetInfo.isNative
            ? 'createAccount'
            : 'payment',
        announcerContract: ANNOUNCER_CONTRACT,
        schemeId: String(SCHEME_ID),
        ephemeralPubKey: Buffer.from(result.ephemeralPubKey).toString('hex'),
        viewTag: result.viewTag,
        networkPassphrase,
      });

      if (fingerprintIntent(intent) !== fingerprintIntent(simulation.intent)) {
        setSimulation(emptyStellarSendSimulation());
        setError(
          'The network, account, recipient, asset, amount, fee, memo, or contract arguments changed since the simulation. Review a fresh simulation before signing.',
        );
        setIsPending(false);
        return;
      }

      try {
        assertStellarTransactionIntent(classicTx, intent);
      } catch (intentError) {
        setSimulation(emptyStellarSendSimulation());
        throw intentError;
      }

      const signedXdr = await operation.run(() => signTransaction(classicTx.toXDR()));
      const signedCheck = verifyStellarSignedTransaction(classicTx, signedXdr, networkPassphrase);
      if (!signedCheck.ok) {
        setSimulation(emptyStellarSendSimulation());
        throw new Error(
          `Your wallet returned a transaction that does not match the confirmed intent (${signedCheck.mismatches
            .map((mismatch) => mismatch.field)
            .join(', ')}). Nothing was submitted. Review a fresh simulation and confirm again.`,
        );
      }

      txHashHex = classicTx.hash().toString('hex');
      setTxHash(txHashHex);

      addActivity({
        id: txHashHex,
        chain: 'stellar',
        wallet: address,
        kind: 'stealth-send',
        direction: 'out',
        status: 'pending',
        amount: amountValue,
        recipient: metaAddress,
        timestamp: Date.now(),
      });

      const submittedHash = await submitStellarTransactionOnce(
        operationId,
        txHashHex,
        signedXdr,
        () => {
          operation.assertCurrent();
          return broadcastStellarTransaction(signedXdr, txHashHex, horizonUrl);
        },
        {
          stealthAddress: result.stealthAddress,
          ephemeralPubKey: Array.from(result.ephemeralPubKey, (byte) =>
            byte.toString(16).padStart(2, '0'),
          ).join(''),
          viewTag: result.viewTag,
        },
        operation.assertCurrent,
      );

      operation.assertCurrent();
      setTxHash(submittedHash);

      // Add recipient to history after successful send
      addToHistory(recipient);

      // Announce via Soroban (best-effort)
      try {
        const { rpc: rpcMod } = await import('@stellar/stellar-sdk');
        const soroban =
          (window as any).sorobanServerMock || new rpcMod.Server(STELLAR_NETWORK.rpcUrl);
        const announcerContract = new Contract(getStellarContractId('announcer'));

        const freshRes = await fetchWithRetry(`${horizonUrl}/accounts/${address}`, {}, { onRetry });
        operation.assertCurrent();
        setRetryStatus('');
        const freshData = await freshRes.json();
        const freshAccount = new Account(address, freshData.sequence);

        const announceTx = buildAnnouncementTransaction({
          sourceAccount: freshAccount,
          announcerContractId: getStellarContractId('announcer'),
          schemeId: SCHEME_ID,
          stealthAddress: result.stealthAddress,
          ephemeralPubKey: result.ephemeralPubKey,
          viewTag: result.viewTag,
          networkPassphrase,
        });

        const simulated: unknown = await withRetry(() => soroban.simulateTransaction(announceTx), {
          onRetry,
        });
        operation.assertCurrent();
        setRetryStatus('');
        if (
          simulated &&
          typeof simulated === 'object' &&
          !('error' in (simulated as Record<string, unknown>))
        ) {
          const assembled = rpcMod
            .assembleTransaction(
              announceTx,
              simulated as Parameters<typeof rpcMod.assembleTransaction>[1],
            )
            .build();

          const signedAnnounce = await operation.run(() => signTransaction(assembled.toXDR()));
          const announceCheck = verifyStellarSignedTransaction(
            assembled,
            signedAnnounce,
            networkPassphrase,
          );
          if (!announceCheck.ok) {
            throw new Error('Announcer payload did not match the confirmed contract call');
          }
          operation.assertCurrent();
          await soroban.sendTransaction(
            TransactionBuilder.fromXDR(signedAnnounce, networkPassphrase),
          );
        }
      } catch {
        // Announcement is best-effort — payment already succeeded
      } finally {
        if (operation.isCurrent()) setRetryStatus('');
      }

      operation.assertCurrent();
      setIsSuccess(true);
      updateActivity(txHashHex, 'confirmed');
      try {
        await releaseSubmissionDraft(draft, operationId);
      } catch {
        if (operation.isCurrent())
          setError('Transaction submitted, but its retry state could not be cleared.');
      }
    } catch (err) {
      if (!operation.isCurrent()) return;
      setRetryStatus('');
      if (txHashHex && !(err instanceof TransactionSubmissionUnknownError)) {
        updateActivity(txHashHex, 'failed');
      }
      const message = err instanceof Error ? err.message : t('common.transactionFailed');
      if (operationId && txHashHex && signedXdr) {
        const queued = useOfflineQueueStore.getState().enqueueSignedSubmit({
          operationId,
          chain: 'stellar',
          txHash: txHashHex,
          signedXdr,
        });
        if (queued) {
          void useOfflineQueueStore.getState().reconcile();
        } else {
          setError(
            `${message} The retry envelope could not be added because the offline queue is full.`,
          );
          return;
        }
      }
      setError(message);
    } finally {
      finishTransaction();
      if (!operation.isCurrent()) return;
      setIsPending(false);
    }
  }, [
    session,
    address,
    recipient,
    amount,
    assetKey,
    memo,
    simulation,
    signTransaction,
    t,
    paramExp,
    canSubmit,
    isNetworkMismatch,
    isPending,
    isExpired,
    validationError,
  ]);

  const reset = () => {
    const currentSubmission = submissionDraftRef.current;
    if (currentSubmission) {
      void releaseSubmissionDraft(currentSubmission.draft, currentSubmission.operationId);
      submissionDraftRef.current = null;
    }
    operationIdOverrideRef.current = null;
    setRecipient(paramTo || '');
    setAmount(paramAmount || '');
    setMemo(paramMemo || '');
    setStealthResult(null);
    setTxHash(null);
    setIsSuccess(false);
    if (!isExpired) {
      setError('');
    }
    setTouched({ recipient: false, amount: false });
    setSubmitAttempted(false);
    setAssetKey('XLM');
    setAllBalances({});
    setSourceBalance(null);
    setBalanceLookupError('');
    setShowUnknownWarning(false);
    setShowSaveDialog(false);
    setContactName('');
  };

  const handleSaveContact = () => {
    if (contactName.trim() && recipient) {
      addContact(recipient, contactName.trim());
      setShowSaveDialog(false);
      setContactName('');
    }
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setRecipient(text);
      setTouched((prev) => ({ ...prev, recipient: true }));
    } catch {
      // Clipboard access denied
    }
  };

  if (!isConnected) {
    return (
      <section className="flex flex-col gap-3">
        <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
          {t('stellar.network')}
        </span>
        <h1 className="font-heading text-[28px] font-bold uppercase tracking-tight text-on-surface">
          {t('stellar.sendTitle')}
        </h1>
        <p className="font-body text-sm leading-relaxed text-on-surface-variant">
          {t('stellar.sendConnectPrompt')}
        </p>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-8">
      <ExpiringNamesBanner />

      <div className="flex flex-col gap-2">
        <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
          {t('stellar.network')}
        </span>
        <h1 className="font-heading text-[28px] font-bold uppercase tracking-tight text-on-surface">
          {t('stellar.sendTitle')}
        </h1>
        <p className="font-body text-sm leading-relaxed text-on-surface-variant">
          {t('stellar.sendDescription')}
        </p>
      </div>

      {!stealthResult && (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-1.5">
            <label className="font-mono text-[10px] uppercase tracking-widest text-outline">
              {t('common.recipientMetaAddress')}
            </label>
            <div className="flex flex-col gap-2">
              <input
                type="text"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder={t('stellar.recipientPlaceholder')}
                className="h-12 w-full border border-outline-variant bg-surface px-4 font-mono text-sm text-primary placeholder:text-outline focus:border-primary"
              />
              <div className="flex justify-end gap-4">
                <button
                  type="button"
                  onClick={handlePaste}
                  className="font-heading text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-primary"
                >
                  {t('common.paste')}
                </button>
                <button
                  ref={scanQrTriggerRef}
                  type="button"
                  onClick={openQrScanner}
                  className="font-heading text-[10px] uppercase tracking-widest text-primary transition-colors hover:brightness-110"
                >
                  Scan QR
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="font-mono text-[10px] uppercase tracking-widest text-outline">
              {t('common.amount')}
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  type="text"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.0"
                  className="h-12 w-full border border-outline-variant bg-surface px-4 pr-4 font-heading text-2xl text-primary placeholder:text-outline focus:border-primary"
                />
              </div>
              <AssetPicker
                balances={balanceEntries}
                selectedKey={assetKey as string}
                onSelect={(key) => setAssetKey(key as StellarAssetKey)}
                trustlineWarning={trustlineWarning}
                disabled={isPending}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2 border-t border-outline-variant/30 pt-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
                {t('common.networkFee')}
              </span>
              <span className="font-mono text-[10px] text-on-surface-variant">
                {t('stellar.networkFeeAmount')}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
                {t('common.announcerContract')}
              </span>
              <span className="font-mono text-[10px] text-on-surface-variant">
                {t('stellar.announcerContractName')}
              </span>
            </div>
          </div>

          {simulation.status === 'loading' && (
            <div className="border border-outline-variant bg-surface-container p-4">
              <p className="font-heading text-[11px] uppercase tracking-widest text-on-surface">
                Simulating transfer
              </p>
              <p className="mt-2 text-sm text-on-surface-variant">
                Simulating Soroban pre-flight...
              </p>
            </div>
          )}

          {simulation.status === 'error' && (
            <p className="text-sm text-error">{simulation.error}</p>
          )}

          {simulation.status === 'success' && simulationMatchesForm && (
            <div
              data-testid="intent-confirmation"
              className="border border-outline-variant bg-surface-container p-4"
            >
              <div className="flex items-center justify-between gap-4">
                <p className="font-heading text-[11px] uppercase tracking-widest text-on-surface">
                  Confirm transaction
                </p>
                <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
                  Simulated
                </span>
              </div>
              <p className="mt-2 text-xs text-on-surface-variant">
                These are the exact values the wallet will sign. Nothing is submitted unless the
                signed payload matches this fingerprint.
              </p>
              <dl className="mt-4 grid gap-3 text-sm">
                {describeIntent(simulation.intent).map((field) => (
                  <div key={field.label} className="flex items-start justify-between gap-4">
                    <dt className="font-mono text-[10px] uppercase tracking-widest text-outline">
                      {field.label}
                    </dt>
                    <dd
                      data-testid={
                        field.label === 'Intent fingerprint' ? 'intent-fingerprint' : undefined
                      }
                      className="max-w-[65%] min-w-0 break-all text-right font-mono text-xs text-on-surface-variant"
                    >
                      {field.value}
                    </dd>
                  </div>
                ))}
                <div className="flex items-start justify-between gap-4">
                  <dt className="font-mono text-[10px] uppercase tracking-widest text-outline">
                    Predicted fee
                  </dt>
                  <dd className="text-right font-mono text-xs text-on-surface-variant">
                    {simulation.fee}
                  </dd>
                </div>
              </dl>
            </div>
          )}

          {error && <p className="text-sm text-error">{error}</p>}

          {queuedOffline && !error && (
            <p role="status" className="text-sm text-on-surface-variant">
              You&apos;re offline — this send was queued. Review and sign it from the offline queue
              after you reconnect.
            </p>
          )}

          {isUnknownRecipient && (
            <div className="flex flex-col gap-3 rounded border border-outline-variant/50 bg-surface-container p-4">
              <div className="flex items-start gap-2">
                <span className="text-lg">⚠️</span>
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-medium text-on-surface">
                    You haven't paid this recipient before
                  </p>
                  <p className="text-xs text-on-surface-variant">
                    This address is not in your contacts or payment history. Please verify the
                    address carefully before sending.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowSaveDialog(true)}
                className="h-9 w-full border border-outline-variant font-heading text-[11px] font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright"
              >
                Save to contacts
              </button>
            </div>
          )}

          {showSaveDialog && (
            <div className="flex flex-col gap-3 rounded border border-outline-variant bg-surface-container p-4">
              <label className="font-mono text-[10px] uppercase tracking-widest text-outline">
                Contact Name
              </label>
              <input
                type="text"
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                placeholder="Enter a name for this contact"
                className="h-10 w-full border border-outline-variant bg-surface px-3 font-mono text-sm text-primary placeholder:text-outline focus:border-primary"
                autoFocus
              />
              <div className="flex gap-2">
                <button
                  onClick={() => setShowSaveDialog(false)}
                  className="h-9 flex-1 border border-outline-variant font-heading text-[11px] font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSaveContact}
                  disabled={!contactName.trim()}
                  className="h-9 flex-1 bg-primary font-heading text-[11px] font-semibold uppercase tracking-widest text-surface transition-colors hover:brightness-110 disabled:opacity-30"
                >
                  Save
                </button>
              </div>
            </div>
          )}

          <button
            onClick={handleSend}
            disabled={!canSubmit}
            className="h-12 w-full bg-primary font-heading text-[13px] font-semibold uppercase tracking-widest text-surface transition-colors hover:brightness-110 disabled:opacity-30"
          >
            {isPending ? t('common.confirmInWallet') : t('common.sendPrivately')}
          </button>
        </div>
      )}

      {stealthResult && (
        <div className="flex flex-col gap-5 border border-outline-variant bg-surface-container p-5 sm:p-6">
          <div className="flex items-center gap-2">
            {isSuccess ? (
              <span className="inline-block h-1.5 w-1.5 bg-tertiary"></span>
            ) : (
              <span
                className={`inline-block h-1.5 w-1.5 ${
                  error ? 'bg-error' : 'animate-pulse bg-primary'
                }`}
              ></span>
            )}
            <span className="font-heading text-xs font-semibold uppercase tracking-widest text-on-surface">
              {error
                ? t('common.transactionFailed')
                : isSuccess
                  ? t('common.transferComplete')
                  : t('common.pending')}
            </span>
          </div>

          {error && (
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          )}

          <div className="flex flex-col gap-3">
            <div>
              <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
                {t('common.stealthAddress')}
              </span>
              <div className="mt-0.5 flex items-center gap-2">
                <StellarLink
                  value={stealthResult.stealthAddress}
                  type="account"
                  className="max-w-full"
                  linkClassName="text-xs"
                />
              </div>
            </div>

            {error && <p className="text-sm text-error">{error}</p>}

            {txHash && (
              <div>
                <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
                  {t('common.transactionHash')}
                </span>
                <div className="mt-0.5 flex items-center gap-2">
                  <StellarLink
                    value={txHash}
                    type="tx"
                    className="max-w-full"
                    linkClassName="text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          {isSuccess && (
            <button
              onClick={reset}
              className="h-11 w-full border border-outline-variant font-heading text-[13px] font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright"
            >
              {t('common.newTransfer')}
            </button>
          )}

          {!isSuccess && !txHash && error && (
            <button
              onClick={reset}
              className="h-11 w-full border border-outline-variant font-heading text-[13px] font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright"
            >
              Start over
            </button>
          )}
        </div>
      )}
      {showNetworkModal && <NetworkMismatchModal onClose={() => setShowNetworkModal(false)} />}

      {isScanningQR && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="qr-scanner-title"
        >
          <div
            ref={scannerContainerRef}
            className="flex w-full max-w-sm flex-col gap-4 border border-outline-variant bg-surface-container p-5 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2
                id="qr-scanner-title"
                className="font-heading text-lg font-bold uppercase tracking-tight text-on-surface"
              >
                Scan recipient QR
              </h2>
              <button
                ref={closeScannerRef}
                type="button"
                onClick={() => setIsScanningQR(false)}
                aria-label="Close QR scanner"
                className="p-1 text-outline transition-colors hover:text-primary"
              >
                ×
              </button>
            </div>

            {!cameraUnavailable && (
              <div
                className="overflow-hidden bg-black"
                aria-label="Live camera preview for QR scanning"
                role="img"
              >
                <QrReader
                  constraints={{ video: { facingMode: { ideal: 'environment' } } }}
                  scanDelay={300}
                  onResult={handleScanResult}
                  containerStyle={{ width: '100%' }}
                  videoStyle={{ width: '100%', height: 'auto' }}
                />
              </div>
            )}

            {cameraUnavailable && (
              <div className="border border-error/40 bg-error/10 p-3">
                <p className="font-body text-sm text-error">
                  Camera permission was denied or the camera is unavailable.
                </p>
                <p className="mt-1 font-body text-xs text-on-surface-variant">
                  Select a screenshot or saved QR image instead.
                </p>
              </div>
            )}

            {scannerError && !cameraUnavailable && (
              <p role="alert" className="font-body text-sm text-error">
                {scannerError}
              </p>
            )}

            <input
              ref={qrImageInputRef}
              type="file"
              accept="image/*"
              onChange={handleQrImage}
              className="hidden"
              aria-label="Choose a QR code image"
            />
            <button
              type="button"
              onClick={() => qrImageInputRef.current?.click()}
              disabled={isDecodingQrImage}
              className="h-11 w-full border border-outline-variant font-heading text-[11px] font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright disabled:opacity-50"
            >
              {isDecodingQrImage ? 'Reading image...' : 'Choose QR image'}
            </button>
            <p className="font-body text-[11px] leading-relaxed text-outline">
              QR images are decoded locally in your browser and are never uploaded.
            </p>
            <p className="font-body text-[11px] leading-relaxed text-outline">
              Keyboard: <kbd className="font-mono">Space</kbd> toggles camera ·{' '}
              <kbd className="font-mono">U</kbd> opens image picker ·{' '}
              <kbd className="font-mono">Esc</kbd> closes
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
