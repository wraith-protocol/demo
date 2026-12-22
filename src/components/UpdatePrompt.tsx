import { useAppUpdate } from '@/hooks/useAppUpdate';
import { useTranslation } from 'react-i18next';

/**
 * UpdatePrompt
 *
 * Shows a dismissible banner when a new service worker has finished installing
 * and is waiting to take over. The old worker keeps serving the current app
 * until the user chooses to reload, so a deploy never interrupts an in-flight
 * transaction or a half-derived stealth key.
 *
 * "Later" hides the prompt for this session; the next deploy re-announces
 * itself. Reloading is what actually swaps the worker (and therefore the
 * versioned caches).
 */
export function UpdatePrompt() {
  const { t } = useTranslation();
  const {
    promptVisible,
    applying,
    blockedReason,
    compatibilityError,
    error,
    applyUpdate,
    dismiss,
  } = useAppUpdate();

  if (!promptVisible && !compatibilityError) return null;

  const localizeUpdateText = (value: string | null, kind: 'status' | 'error') => {
    if (!value) return null;
    const statusKeys: Record<string, string> = {
      'Checking the application version before allowing transactions.': 'appUpdate.checkingVersion',
      'Finish the active transaction before reloading (simulation, wallet approval, submission or reconciliation).':
        'appUpdate.activeTransaction',
      'An application update is in progress. Wait for the reload.': 'appUpdate.updateInProgress',
      'Reconnect before applying the update. Your draft is saved.': 'appUpdate.reconnect',
    };
    const errorKeys: Record<string, string> = {
      'Keep this tab open until its transaction is finished and its draft can be saved.':
        'appUpdate.keepTabOpen',
      'An open tab is busy or could not save its draft. Finish its transaction or close that tab, then try Reload again.':
        'appUpdate.busyTab',
    };
    const key = kind === 'status' ? statusKeys[value] : errorKeys[value];
    if (key) return t(key);
    if (
      value ===
      'This tab uses a different application or transaction version. Finish active transactions in other tabs, then reload to update. Your saved transactions have been kept.'
    ) {
      return t('appUpdate.compatibility');
    }
    if (
      value ===
      'Saved transaction state could not be read. Keep this tab open and restore storage access before updating.'
    ) {
      return t('appUpdate.storageRead');
    }
    return kind === 'error' ? t('appUpdate.updateFailed') : t('appUpdate.unknownStatus');
  };

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t('appUpdate.ariaLabel')}
      className="border-b border-outline-variant bg-surface-container px-4 py-2.5 sm:px-6"
    >
      <div className="mx-auto flex max-w-[720px] flex-wrap items-center gap-3">
        <p className="flex-1 font-body text-sm text-on-surface-variant">
          {localizeUpdateText(compatibilityError, 'status') || t('appUpdate.ready')}
          {blockedReason && (
            <span className="ml-1">{localizeUpdateText(blockedReason, 'status')}</span>
          )}
          {error && (
            <span role="alert" className="ml-1 text-error">
              {t('appUpdate.updateFailed')}
              {error !== 'Update failed' && <>: {localizeUpdateText(error, 'error')}</>}
            </span>
          )}
        </p>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={applyUpdate}
            disabled={applying || !!blockedReason}
            className="h-8 border border-primary px-3 font-heading text-[10px] font-semibold uppercase tracking-widest text-primary transition-colors hover:bg-primary hover:text-surface disabled:opacity-50"
          >
            {applying ? t('appUpdate.reloading') : t('appUpdate.reload')}
          </button>
          <button
            type="button"
            onClick={dismiss}
            disabled={applying}
            className="h-8 px-2 font-heading text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-on-surface-variant disabled:opacity-50"
          >
            {t('appUpdate.later')}
          </button>
        </div>
      </div>
    </div>
  );
}
