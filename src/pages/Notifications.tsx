import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNotificationsStore, type NotificationEntry } from '@/stores/notificationsStore';

// ─── helpers ────────────────────────────────────────────────────────────────

function formatTs(ts: number, locale: string): string {
  return new Date(ts).toLocaleString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toDateInputValue(ms: number): string {
  // Produces "YYYY-MM-DD" in local time for <input type="date">
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dateInputToStartOfDay(value: string): number {
  // Parse "YYYY-MM-DD" as local midnight → epoch ms
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

function dateInputToEndOfDay(value: string): number {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

// ─── notification row ───────────────────────────────────────────────────────

function NotificationRow({
  n,
  onMarkRead,
  onMarkUnread,
  onRemove,
  locale,
}: {
  n: NotificationEntry;
  onMarkRead: (id: string) => void;
  onMarkUnread: (id: string) => void;
  onRemove: (id: string) => void;
  locale: string;
}) {
  const { t } = useTranslation();

  return (
    <div
      className={`flex flex-col gap-3 border p-4 transition-colors ${
        n.read
          ? 'border-outline-variant bg-surface-container'
          : 'border-outline-variant bg-surface-bright'
      }`}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-2">
          {!n.read && (
            <span
              className="h-2 w-2 flex-shrink-0 bg-tertiary"
              aria-label={t('notifications.unread')}
            />
          )}
          <span
            className={`font-heading text-sm font-bold uppercase tracking-wider ${
              n.read ? 'text-on-surface-variant' : 'text-on-surface'
            }`}
          >
            {n.title}
          </span>
        </div>
        <span className="flex-shrink-0 font-mono text-[10px] text-outline">
          {formatTs(n.timestamp, locale)}
        </span>
      </div>

      <p className="font-body text-sm leading-relaxed text-on-surface-variant">{n.body}</p>

      {(n.amount || n.asset || n.sender) && (
        <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-outline-variant pt-2">
          {n.amount && (
            <span className="font-mono text-[10px] text-outline">
              <span className="uppercase tracking-widest">{t('common.amount')} </span>
              <span className="text-on-surface">{n.amount}</span>
            </span>
          )}
          {n.asset && (
            <span className="font-mono text-[10px] text-outline">
              <span className="uppercase tracking-widest">{t('notifications.asset')} </span>
              <span className="text-on-surface">{n.asset}</span>
            </span>
          )}
          {n.sender && (
            <span className="font-mono text-[10px] text-outline">
              <span className="uppercase tracking-widest">{t('notifications.sender')} </span>
              <span className="text-on-surface" title={n.sender}>
                {n.sender.length > 28
                  ? `${n.sender.slice(0, 10)}…${n.sender.slice(-10)}`
                  : n.sender}
              </span>
            </span>
          )}
        </div>
      )}

      <div className="flex items-center gap-3">
        {n.read ? (
          <button
            onClick={() => onMarkUnread(n.id)}
            className="font-mono text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-on-surface-variant"
          >
            {t('notifications.markUnread')}
          </button>
        ) : (
          <button
            onClick={() => onMarkRead(n.id)}
            className="font-mono text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-on-surface-variant"
          >
            {t('notifications.markRead')}
          </button>
        )}
        <button
          onClick={() => onRemove(n.id)}
          className="font-mono text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-error"
        >
          {t('notifications.delete')}
        </button>
      </div>
    </div>
  );
}

// ─── page ───────────────────────────────────────────────────────────────────

export default function Notifications() {
  const { t, i18n } = useTranslation();
  const { notifications, markRead, markUnread, markAllRead, removeNotification, clearAll, search } =
    useNotificationsStore();

  const [query, setQuery] = useState('');
  const [sinceDate, setSinceDate] = useState('');
  const [untilDate, setUntilDate] = useState('');
  const [showUnreadOnly, setShowUnreadOnly] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const locale = i18n.resolvedLanguage ?? i18n.language;

  const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);

  const filtered = useMemo(() => {
    const since = sinceDate ? dateInputToStartOfDay(sinceDate) : undefined;
    const until = untilDate ? dateInputToEndOfDay(untilDate) : undefined;
    const results = search({ query: query || undefined, since, until });
    if (showUnreadOnly) return results.filter((n) => !n.read);
    return results;
  }, [search, query, sinceDate, untilDate, showUnreadOnly, notifications]);

  const today = toDateInputValue(Date.now());

  return (
    <div className="flex flex-col gap-8">
      {/* ── heading ── */}
      <section className="flex flex-col gap-2">
        <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
          {t('notifications.history')}
        </span>
        <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
          <h1 className="font-heading text-[28px] font-bold uppercase tracking-tight text-on-surface">
            {t('notifications.title')}
            {unreadCount > 0 && (
              <span className="ml-3 bg-tertiary px-2 py-0.5 font-mono text-xs font-normal text-surface">
                {unreadCount}
              </span>
            )}
          </h1>
          <div className="flex gap-3">
            {unreadCount > 0 && (
              <button
                onClick={() => {
                  markAllRead();
                  setAnnouncement(t('notifications.allMarkedRead'));
                }}
                className="font-mono text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-on-surface-variant"
              >
                {t('notifications.markAllRead')}
              </button>
            )}
            {notifications.length > 0 && (
              <button
                onClick={() => {
                  clearAll();
                  setAnnouncement(t('notifications.clearedAll'));
                }}
                className="font-mono text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-error"
              >
                {t('notifications.clearAll')}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* ── search + filter ── */}
      <section className="flex flex-col gap-4 border border-outline-variant p-4">
        <span className="font-mono text-[10px] uppercase tracking-widest text-outline">
          {t('notifications.searchFilter')}
        </span>

        {/* search input */}
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('notifications.searchPlaceholder')}
          className="w-full border border-outline bg-surface px-3 py-2 font-mono text-sm text-on-surface placeholder-outline outline-none transition-colors focus:border-tertiary"
          aria-label={t('notifications.searchAriaLabel')}
        />

        {/* date range + unread filter */}
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1">
            <label className="font-mono text-[10px] uppercase tracking-widest text-outline">
              {t('notifications.from')}
            </label>
            <input
              type="date"
              value={sinceDate}
              max={untilDate || today}
              onChange={(e) => setSinceDate(e.target.value)}
              className="border border-outline bg-surface px-3 py-2 font-mono text-sm text-on-surface outline-none transition-colors focus:border-tertiary"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="font-mono text-[10px] uppercase tracking-widest text-outline">
              {t('notifications.to')}
            </label>
            <input
              type="date"
              value={untilDate}
              min={sinceDate || undefined}
              max={today}
              onChange={(e) => setUntilDate(e.target.value)}
              className="border border-outline bg-surface px-3 py-2 font-mono text-sm text-on-surface outline-none transition-colors focus:border-tertiary"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 pb-2 font-mono text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-on-surface-variant">
            <input
              type="checkbox"
              checked={showUnreadOnly}
              onChange={(e) => setShowUnreadOnly(e.target.checked)}
              className="h-4 w-4 accent-tertiary"
            />
            {t('notifications.unreadOnly')}
          </label>

          {(query || sinceDate || untilDate || showUnreadOnly) && (
            <button
              onClick={() => {
                setQuery('');
                setSinceDate('');
                setUntilDate('');
                setShowUnreadOnly(false);
              }}
              className="pb-2 font-mono text-[10px] uppercase tracking-widest text-outline transition-colors hover:text-on-surface-variant"
            >
              {t('notifications.reset')}
            </button>
          )}
        </div>
      </section>

      {/* ── results ── */}
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span
            role="status"
            aria-live="polite"
            className="font-mono text-[10px] uppercase tracking-widest text-outline"
          >
            {t('notifications.resultCount', { count: filtered.length })}
          </span>
        </div>
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {announcement}
        </span>

        {notifications.length === 0 && (
          <p className="font-body text-sm text-on-surface-variant">{t('notifications.empty')}</p>
        )}

        {notifications.length > 0 && filtered.length === 0 && (
          <p className="font-body text-sm text-on-surface-variant">
            {t('notifications.noMatches')}
          </p>
        )}

        <div className="flex flex-col gap-2">
          {filtered.map((n) => (
            <NotificationRow
              key={n.id}
              n={n}
              locale={locale}
              onMarkRead={(id) => {
                markRead(id);
                setAnnouncement(t('notifications.markedRead'));
              }}
              onMarkUnread={(id) => {
                markUnread(id);
                setAnnouncement(t('notifications.markedUnread'));
              }}
              onRemove={(id) => {
                removeNotification(id);
                setAnnouncement(t('notifications.deleted'));
              }}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
