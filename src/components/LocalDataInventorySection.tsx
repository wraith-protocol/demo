import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccount } from 'wagmi';
import { useWallet } from '@solana/wallet-adapter-react';
import { ccc } from '@ckb-ccc/connector-react';
import { useChain } from '@/context/ChainContext';
import { useStellarWallet } from '@/context/StellarWalletContext';
import { useStealthKeys } from '@/context/StealthKeysContext';
import { horizenTestnet } from '@/config';
import { getStellarNetworkConfig } from '@/lib/stellar/deployments';
import {
  INVENTORY_CATEGORIES,
  INVENTORY_CATEGORY_LABELS,
  LocalDataDeletionBlockedError,
  buildLocalDataExport,
  buildLocalDataInventory,
  createLocalDataScope,
  deleteLocalData,
  executeFullLocalReset,
  previewFullLocalReset,
  resolveUnresolvedInventoryItem,
  type FullResetPreview,
  type InventoryItem,
  type LocalDataInventory,
  type LocalDataScope,
} from '@/lib/localDataInventory';

interface StatusMessage {
  type: 'success' | 'error';
  text: string;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function LocalDataInventorySection() {
  const { chain } = useChain();
  const { address: evmAddress, chainId: evmChainId } = useAccount();
  const { address: stellarAddress } = useStellarWallet();
  const { publicKey: solanaPublicKey } = useWallet();
  const ckbSigner = ccc.useSigner();
  const { evmMetaAddress, stellarMetaAddress, solanaMetaAddress, ckbMetaAddress } =
    useStealthKeys();

  const [ckbAccount, setCkbAccount] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCkbAccount(null);
    if (!ckbSigner) return;
    ckbSigner
      .getRecommendedAddress()
      .then((address) => {
        if (!cancelled) setCkbAccount(address);
      })
      .catch(() => {
        if (!cancelled) setCkbAccount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [ckbSigner]);

  const activeMetaAddress =
    chain === 'stellar'
      ? stellarMetaAddress
      : chain === 'horizen'
        ? evmMetaAddress
        : chain === 'solana'
          ? solanaMetaAddress
          : ckbMetaAddress;

  const account =
    chain === 'horizen'
      ? (evmAddress ?? null)
      : chain === 'stellar'
        ? stellarAddress
        : chain === 'solana'
          ? (solanaPublicKey?.toBase58() ?? null)
          : ckbAccount;

  const network =
    chain === 'horizen'
      ? String(evmChainId ?? horizenTestnet.id)
      : chain === 'stellar'
        ? getStellarNetworkConfig().name
        : chain === 'solana'
          ? 'devnet'
          : 'testnet';

  const scope: LocalDataScope | null = useMemo(
    () =>
      account
        ? createLocalDataScope(chain, network, account, activeMetaAddress ?? undefined)
        : null,
    [account, activeMetaAddress, chain, network],
  );

  const [inventory, setInventory] = useState<LocalDataInventory | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set<string>());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<StatusMessage | null>(null);
  const [resetPreview, setResetPreview] = useState<FullResetPreview | null>(null);
  const [resetConfirm, setResetConfirm] = useState('');

  const refresh = useCallback(async () => {
    setResetPreview(null);
    setResetConfirm('');
    if (!scope) {
      setInventory(null);
      setSelectedIds(new Set());
      return;
    }
    setBusy(true);
    try {
      const next = await buildLocalDataInventory(scope);
      setInventory(next);
      setSelectedIds(new Set(next.inScopeItems.map((item) => item.id)));
    } catch (error) {
      setInventory(null);
      setMessage({ type: 'error', text: errorText(error, 'Failed to inspect local data.') });
    } finally {
      setBusy(false);
    }
  }, [scope]);

  useEffect(() => {
    setMessage(null);
    void refresh();
  }, [refresh]);

  const visibleItems = useMemo(() => {
    if (!inventory) return [];
    return [...inventory.inScopeItems, ...inventory.sharedItems];
  }, [inventory]);

  const toggleSelection = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExport = async () => {
    if (!scope) return;
    const ids = [...selectedIds];
    if (ids.length === 0) {
      setMessage({ type: 'error', text: 'Select at least one record to export.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const document = await buildLocalDataExport({ scope, selectedIds: ids });
      const blob = new Blob([JSON.stringify(document, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement('a');
      anchor.href = url;
      anchor.download = `wraith-local-data-${scope.chain}-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setMessage({
        type: 'success',
        text: `Exported schema v${document.version} (${document.items.length} records; included categories: ${
          document.includedCategories.join(', ') || 'none'
        }; ${document.disclosure.redactedItemCount} sensitive records redacted).`,
      });
    } catch (error) {
      setMessage({ type: 'error', text: errorText(error, 'Failed to export local data.') });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!scope) return;
    const ids = [...selectedIds];
    if (ids.length === 0) {
      setMessage({ type: 'error', text: 'Select at least one record to delete.' });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const result = await deleteLocalData({ scope, itemIds: ids, includeShared: true });
      await refresh();
      setMessage({
        type: 'success',
        text: `Deleted ${result.deletedIds.length} selected local data record${
          result.deletedIds.length === 1 ? '' : 's'
        } for ${scope.chain}/${scope.network}.`,
      });
    } catch (error) {
      if (error instanceof LocalDataDeletionBlockedError) {
        setMessage({
          type: 'error',
          text: `${error.message} Resolve every blocker shown below before deleting.`,
        });
      } else {
        setMessage({ type: 'error', text: errorText(error, 'Failed to delete local data.') });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResolveBlocker = async (item: InventoryItem) => {
    if (!scope) return;
    const confirmed = window.confirm(
      'Discard this transaction record? Only do this after checking whether the transaction landed in an explorer. This cannot be undone.',
    );
    if (!confirmed) return;
    setBusy(true);
    setMessage(null);
    try {
      await resolveUnresolvedInventoryItem(item.id, scope);
      await refresh();
      setMessage({
        type: 'success',
        text: 'Transaction blocker explicitly discarded. You can delete the remaining local data now.',
      });
    } catch (error) {
      setMessage({ type: 'error', text: errorText(error, 'Failed to resolve blocker.') });
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewReset = async () => {
    if (!scope) return;
    setBusy(true);
    setMessage(null);
    try {
      const preview = await previewFullLocalReset(scope);
      setResetPreview(preview);
      setResetConfirm('');
    } catch (error) {
      setMessage({ type: 'error', text: errorText(error, 'Failed to build reset preview.') });
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteReset = async () => {
    if (!scope || !resetPreview) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await executeFullLocalReset({
        preview: resetPreview,
        confirmation: resetConfirm,
      });
      setResetPreview(null);
      setResetConfirm('');
      await refresh();
      setMessage({
        type: 'success',
        text: `Full local reset deleted ${result.deletedIds.length} Wraith record${
          result.deletedIds.length === 1 ? '' : 's'
        }. Reload the page to clear any in-memory store state.`,
      });
    } catch (error) {
      setMessage({
        type: 'error',
        text: errorText(error, 'Failed to complete the full local reset.'),
      });
    } finally {
      setBusy(false);
    }
  };

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of visibleItems) {
      counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
    }
    return counts;
  }, [visibleItems]);

  return (
    <>
      <fieldset className="flex flex-col gap-4 border border-outline-variant bg-surface-container p-5">
        <legend className="font-mono text-[10px] uppercase tracking-widest text-on-surface">
          Local Data Inventory
        </legend>
        <p className="font-body text-xs leading-relaxed text-on-surface-variant">
          Inspect, export, or selectively delete data this browser stores for the active wallet and
          network. Sensitive records, signed envelopes, encrypted payloads, and passkey material are
          never included in ordinary exports.
        </p>

        {!scope ? (
          <p className="font-mono text-xs text-amber-400">
            Connect a {chain} wallet to inventory local data for this wallet and network.
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5 border border-outline-variant/60 bg-surface/50 p-3">
              <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
                Active scope
              </span>
              <code className="break-all font-mono text-[11px] text-primary">
                {scope.chain} / {scope.network} / {scope.account}
              </code>
              {inventory && (
                <span className="font-mono text-[10px] text-on-surface-variant">
                  {inventory.inScopeItems.length} scoped records · {inventory.sharedItems.length}{' '}
                  shared app records · {inventory.blockers.length} unresolved transaction blocker
                  {inventory.blockers.length === 1 ? '' : 's'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={busy}
                className="h-9 border border-outline-variant bg-surface px-4 font-heading text-xs font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright disabled:opacity-30"
              >
                {busy ? 'Refreshing…' : 'Refresh Inventory'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(new Set(inventory?.inScopeItems.map((item) => item.id) ?? []))
                }
                disabled={busy || !inventory}
                className="h-9 border border-outline-variant bg-surface px-4 font-heading text-xs font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright disabled:opacity-30"
              >
                Select Scoped Records
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                disabled={busy || selectedIds.size === 0}
                className="h-9 border border-outline-variant bg-surface px-4 font-heading text-xs font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright disabled:opacity-30"
              >
                Clear Selection
              </button>
            </div>

            {inventory && inventory.blockers.length > 0 && (
              <div className="flex flex-col gap-2 border border-error/40 bg-error/10 p-3">
                <span className="font-mono text-[10px] font-bold uppercase tracking-widest text-error">
                  Active or ambiguous transactions must be resolved first
                </span>
                {inventory.blockers.map((blocker) => (
                  <div
                    key={`blocker-${blocker.id}`}
                    className="flex flex-col gap-2 border border-outline-variant bg-surface p-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-mono text-[11px] text-on-surface">
                        {blocker.label}: {blocker.summary}
                      </span>
                      {blocker.blockerReason && (
                        <span className="font-mono text-[10px] text-error">
                          {blocker.blockerReason}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleResolveBlocker(blocker)}
                      disabled={busy}
                      className="h-8 shrink-0 border border-error/50 bg-surface px-3 font-heading text-[10px] font-semibold uppercase tracking-widest text-error transition-colors hover:bg-error/10 disabled:opacity-30"
                    >
                      Explicitly Discard
                    </button>
                  </div>
                ))}
              </div>
            )}

            {inventory && visibleItems.length === 0 && (
              <p className="font-mono text-xs text-on-surface-variant">
                No local data found for this wallet and network.
              </p>
            )}

            {visibleItems.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] uppercase tracking-wider text-outline">
                  {INVENTORY_CATEGORIES.filter((category) => categoryCounts.has(category)).map(
                    (category) => (
                      <span key={category}>
                        {category}: {categoryCounts.get(category)}
                      </span>
                    ),
                  )}
                </div>
                <div className="max-h-96 overflow-auto border border-outline-variant bg-surface">
                  {visibleItems.map((item) => {
                    const checked = selectedIds.has(item.id);
                    return (
                      <label
                        key={item.id}
                        className={`flex cursor-pointer items-start gap-3 border-b border-outline-variant/40 p-2.5 last:border-b-0 ${
                          checked ? 'bg-surface-bright' : 'hover:bg-surface-bright/60'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelection(item.id)}
                          className="mt-0.5 h-4 w-4 border-outline-variant bg-surface text-primary focus:ring-0"
                        />
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="font-heading text-xs font-semibold text-on-surface">
                              {item.label}
                            </span>
                            <span className="font-mono text-[9px] uppercase tracking-wider text-outline">
                              {item.layer}
                            </span>
                            <span className="font-mono text-[9px] uppercase tracking-wider text-on-surface-variant">
                              {INVENTORY_CATEGORY_LABELS[item.category]}
                            </span>
                            {item.shared && (
                              <span className="border border-outline-variant px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-outline">
                                shared
                              </span>
                            )}
                            {item.sensitive && (
                              <span className="border border-outline-variant px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-outline">
                                withheld from export
                              </span>
                            )}
                            {item.malformed && (
                              <span className="border border-error/50 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-error">
                                malformed
                              </span>
                            )}
                            {item.unresolved && (
                              <span className="border border-error/50 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-error">
                                blocker
                              </span>
                            )}
                          </span>
                          <span className="break-all font-mono text-[10px] text-on-surface-variant">
                            {item.summary}
                          </span>
                          <span className="truncate font-mono text-[10px] text-outline">
                            {item.key}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={busy || selectedIds.size === 0}
                className="h-11 bg-primary px-5 font-heading text-xs font-semibold uppercase tracking-widest text-surface transition-colors hover:brightness-110 disabled:opacity-30"
              >
                Export Selected
              </button>
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={busy || selectedIds.size === 0}
                className="h-11 border border-error/50 bg-surface px-5 font-heading text-xs font-semibold uppercase tracking-widest text-error transition-colors hover:bg-error/10 disabled:opacity-30"
              >
                Delete Selected
              </button>
            </div>
          </>
        )}

        {message && (
          <p
            className={`font-mono text-xs ${
              message.type === 'success' ? 'text-tertiary' : 'text-error'
            }`}
          >
            {message.text}
          </p>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-4 border border-outline-variant bg-surface-container p-5">
        <legend className="font-mono text-[10px] uppercase tracking-widest text-on-surface">
          Full Local Reset
        </legend>
        <p className="font-body text-xs leading-relaxed text-on-surface-variant">
          Remove every Wraith-owned localStorage, sessionStorage, IndexedDB, Cache Storage, and
          service-worker record in this browser, including records for other wallets and networks.
          Other applications&apos; storage is left untouched. Preview the exact confirmation summary
          before resetting.
        </p>

        <button
          type="button"
          onClick={() => void handlePreviewReset()}
          disabled={busy || !scope}
          className="h-11 w-fit border border-outline-variant bg-surface px-5 font-heading text-xs font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-surface-bright disabled:opacity-30"
        >
          {busy ? 'Inspecting…' : 'Preview Reset Summary'}
        </button>

        {resetPreview && (
          <div className="flex flex-col gap-3 border border-outline-variant/60 bg-surface/50 p-3">
            <div className="flex flex-col gap-1">
              {resetPreview.summaryLines.map((line, index) => (
                <span key={index} className="font-mono text-[11px] text-on-surface-variant">
                  {line}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-3 font-mono text-[10px] uppercase tracking-wider text-outline">
              {INVENTORY_CATEGORIES.filter(
                (category) => resetPreview.countsByCategory[category] > 0,
              ).map((category) => (
                <span key={category}>
                  {category}: {resetPreview.countsByCategory[category]}
                </span>
              ))}
            </div>
            {resetPreview.blockers.length > 0 ? (
              <p className="font-mono text-xs text-error">
                Resolve or explicitly discard the transaction blockers in the inventory above before
                running the full reset.
              </p>
            ) : (
              <>
                <label className="flex flex-col gap-1.5">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
                    Type &quot;{resetPreview.confirmationPhrase}&quot; to confirm
                  </span>
                  <input
                    type="text"
                    value={resetConfirm}
                    onChange={(event) => setResetConfirm(event.target.value)}
                    placeholder={resetPreview.confirmationPhrase}
                    className="h-11 w-full border border-outline-variant bg-surface px-3.5 font-mono text-sm text-primary placeholder:text-outline focus:border-primary"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void handleExecuteReset()}
                  disabled={
                    busy || resetConfirm !== resetPreview.confirmationPhrase || !resetPreview
                  }
                  className="h-11 w-fit border border-error/50 bg-surface px-5 font-heading text-xs font-semibold uppercase tracking-widest text-error transition-colors hover:bg-error/10 disabled:opacity-30"
                >
                  Reset All Local Data
                </button>
              </>
            )}
          </div>
        )}
      </fieldset>
    </>
  );
}

export default LocalDataInventorySection;
