import { platformLabel } from '../lib/platform';
import type { MediaInspectResult, QueueItem, QueueStatus } from '../lib/types';

interface BatchQueueProps {
  items: QueueItem[];
  processing: boolean;
  activeResultId?: string | null;
  onSelectItem: (result: MediaInspectResult) => void;
  onRetryItem: (id: string) => void;
  onRetryFailed: () => void;
  onClearDone: () => void;
  onClearAll: () => void;
}

const STATUS_LABEL: Record<QueueStatus, string> = {
  pending: 'Menunggu',
  inspecting: 'Memeriksa...',
  downloading: 'Mengunduh...',
  done: 'Selesai',
  failed: 'Gagal',
};

function statusClassName(status: QueueStatus): string {
  switch (status) {
    case 'inspecting':
    case 'downloading':
      return 'border-[var(--accent)]/35 bg-[var(--accent)]/8 text-[var(--accent)]';
    case 'done':
      return 'border-[var(--success)]/35 bg-[var(--success)]/8 text-[var(--success)]';
    case 'failed':
      return 'border-[var(--danger)]/35 bg-[var(--danger)]/8 text-[var(--danger)]';
    default:
      return 'border-[var(--border)] bg-[var(--background)] text-[var(--text-secondary)]';
  }
}

export function BatchQueue({
  items,
  processing,
  activeResultId,
  onSelectItem,
  onRetryItem,
  onRetryFailed,
  onClearDone,
  onClearAll,
}: BatchQueueProps) {
  if (items.length === 0) return null;

  const doneCount = items.filter((item) => item.status === 'done').length;
  const failedCount = items.filter((item) => item.status === 'failed').length;

  return (
    <section className="surface-card mt-6 overflow-hidden" aria-label="Daftar antrean unduhan">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3 md:px-5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Daftar Antrean</h2>
          <p className="mono text-xs text-[var(--text-secondary)]">
            {doneCount}/{items.length} selesai
            {failedCount > 0 ? ` · ${failedCount} gagal` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {failedCount > 0 ? (
            <button
              type="button"
              onClick={onRetryFailed}
              disabled={processing}
              className="btn-outline h-8 px-2.5 text-xs"
            >
              Ulangi Gagal
            </button>
          ) : null}
          {doneCount > 0 ? (
            <button
              type="button"
              onClick={onClearDone}
              disabled={processing}
              className="btn-outline h-8 px-2.5 text-xs"
            >
              Hapus Selesai
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClearAll}
            disabled={processing}
            className="clear-history-button h-8 px-2.5 py-0 text-xs"
          >
            Bersihkan
          </button>
        </div>
      </div>

      <ul className="divide-y divide-[var(--border)]">
        {items.map((item, index) => {
          const isSelected = Boolean(item.result && activeResultId === item.result.id);
          const canSelect = Boolean(item.result);

          return (
            <li
              key={item.id}
              className={`flex flex-col gap-2 px-4 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between md:px-5 ${
                isSelected ? 'bg-[var(--background)]' : ''
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2.5">
                  <span className="mono w-5 shrink-0 text-xs text-[var(--text-secondary)]">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  {canSelect ? (
                    <button
                      type="button"
                      onClick={() => item.result && onSelectItem(item.result)}
                      className="truncate text-left text-sm font-medium text-[var(--text-primary)] underline-offset-4 hover:text-[var(--accent)] hover:underline"
                      title="Tampilkan di kartu hasil"
                    >
                      {item.title || item.url}
                    </button>
                  ) : (
                    <p className="truncate text-sm font-medium text-[var(--text-primary)]" title={item.url}>
                      {item.title || item.url}
                    </p>
                  )}
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-7 text-xs text-[var(--text-secondary)]">
                  {item.platform ? <span>{platformLabel(item.platform)}</span> : null}
                  {item.formatLabel ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="mono">{item.formatLabel}</span>
                    </>
                  ) : null}
                  {item.title ? (
                    <>
                      {item.platform ? <span aria-hidden="true">·</span> : null}
                      <span className="max-w-[320px] truncate opacity-80">{item.url}</span>
                    </>
                  ) : null}
                </div>

                {item.status === 'failed' && item.error ? (
                  <p className="mt-1 pl-7 text-xs text-[var(--danger)]">{item.error}</p>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-2 pl-7 sm:pl-0">
                {item.status === 'failed' ? (
                  <button
                    type="button"
                    onClick={() => onRetryItem(item.id)}
                    disabled={processing}
                    className="text-xs font-semibold text-[var(--accent)] underline-offset-4 hover:underline disabled:opacity-45"
                  >
                    Ulangi
                  </button>
                ) : null}
                <span
                  className={`mono inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-medium ${statusClassName(
                    item.status,
                  )}`}
                >
                  {STATUS_LABEL[item.status]}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
