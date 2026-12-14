import { useEffect, useMemo, useState } from 'react';
import { buildDirectDownloadUrl, triggerDirectDownload } from '../lib/download';
import { formatAbsoluteTime, formatRelativeTime, sanitizeFilename } from '../lib/format';
import {
  addHistory,
  clearHistory,
  createHistoryItem,
  getHistory,
  HISTORY_EVENT,
  removeHistory,
} from '../lib/history';
import { PLATFORM_LABELS, platformLabel } from '../lib/platform';
import type { DownloadHistoryItem, Platform } from '../lib/types';

type FilterValue = 'all' | Platform;

const FILTERS: Array<{ value: FilterValue; label: string }> = [
  { value: 'all', label: 'Semua' },
  { value: 'youtube', label: PLATFORM_LABELS.youtube },
  { value: 'youtube-music', label: PLATFORM_LABELS['youtube-music'] },
  { value: 'spotify', label: PLATFORM_LABELS.spotify },
  { value: 'tiktok', label: PLATFORM_LABELS.tiktok },
  { value: 'instagram', label: PLATFORM_LABELS.instagram },
];

const PLACEHOLDER_IMAGE = `${import.meta.env.BASE_URL}placeholder.svg`;

function fallbackThumbnail(image: HTMLImageElement): void {
  if (image.dataset.fallback === '1') return;
  image.dataset.fallback = '1';
  image.src = PLACEHOLDER_IMAGE;
}

export function HistoryTable() {
  const [history, setHistory] = useState<DownloadHistoryItem[]>([]);
  const [filter, setFilter] = useState<FilterValue>('all');
  const [query, setQuery] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [, setClock] = useState(0);

  useEffect(() => {
    const sync = () => setHistory(getHistory());
    sync();

    const onStorage = (event: StorageEvent) => {
      if (event.key === 'mv_history') sync();
    };

    window.addEventListener(HISTORY_EVENT, sync);
    window.addEventListener('storage', onStorage);
    const timer = window.setInterval(() => setClock((value) => value + 1), 60_000);

    return () => {
      window.removeEventListener(HISTORY_EVENT, sync);
      window.removeEventListener('storage', onStorage);
      window.clearInterval(timer);
    };
  }, []);

  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase('id-ID');
    return history.filter((item) => {
      const matchesPlatform = filter === 'all' || item.platform === filter;
      const matchesQuery =
        normalizedQuery.length === 0 ||
        item.title.toLocaleLowerCase('id-ID').includes(normalizedQuery);
      return matchesPlatform && matchesQuery;
    });
  }, [history, filter, query]);

  const handleRedownload = (item: DownloadHistoryItem) => {
    setActionError(null);

    const mode = item.formatLabel.toUpperCase().includes('MP3') ? 'mp3' : 'hd';
    const downloadUrl = buildDirectDownloadUrl({ sourceUrl: item.sourceUrl, mode });
    const filename = sanitizeFilename(item.title, mode === 'mp3' ? '.mp3' : '.mp4');

    triggerDirectDownload(downloadUrl, filename);
    addHistory(
      createHistoryItem({
        sourceUrl: item.sourceUrl,
        platform: item.platform,
        title: item.title,
        author: item.author,
        thumbnailUrl: item.thumbnailUrl,
        formatLabel: item.formatLabel,
        fileSizeLabel: item.fileSizeLabel,
      }),
    );
  };

  const handleRemove = (id: string) => {
    setActionError(null);
    removeHistory(id);
  };

  const handleClear = () => {
    if (window.confirm('Hapus seluruh riwayat unduhan dari perangkat ini?')) {
      clearHistory();
    }
  };

  return (
    <div className="surface-card mt-5">
      <div className="flex flex-col gap-4 border-b border-[var(--border)] p-4 md:flex-row md:items-center md:justify-between md:px-5">
        <div className="flex items-center gap-5 overflow-x-auto" role="tablist" aria-label="Filter platform">
          {FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={filter === item.value}
              onClick={() => setFilter(item.value)}
              className={`filter-tab whitespace-nowrap text-sm font-medium ${
                filter === item.value ? 'is-active' : ''
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <div className="search-shell flex h-9 min-w-0 flex-1 items-center md:w-56 md:flex-none">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="ml-3 h-4 w-4 shrink-0 text-[var(--text-secondary)]"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
            >
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
            <label htmlFor="history-search" className="sr-only">
              Cari judul riwayat
            </label>
            <input
              id="history-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Cari judul…"
              className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)]/70"
            />
          </div>
          {history.length > 0 ? (
            <button
              type="button"
              onClick={handleClear}
              className="hidden text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--danger)] md:block"
            >
              Hapus semua
            </button>
          ) : null}
        </div>
      </div>

      {actionError ? (
        <p
          role="alert"
          className="border-b border-[var(--border)] bg-[var(--background)] px-4 py-3 text-sm text-[var(--danger)] md:px-5"
        >
          {actionError}
        </p>
      ) : null}

      <div className="overflow-x-auto">
        <table className="history-table w-full min-w-[860px] border-collapse text-left">
          <thead>
            <tr className="border-b border-[var(--border)]">
              <th scope="col" className="w-[72px] px-4 py-3 text-xs font-semibold text-[var(--text-secondary)] md:px-5">
                Media
              </th>
              <th scope="col" className="px-3 py-3 text-xs font-semibold text-[var(--text-secondary)]">
                Judul
              </th>
              <th scope="col" className="px-3 py-3 text-xs font-semibold text-[var(--text-secondary)]">
                Platform
              </th>
              <th scope="col" className="px-3 py-3 text-xs font-semibold text-[var(--text-secondary)]">
                Format
              </th>
              <th scope="col" className="px-3 py-3 text-xs font-semibold text-[var(--text-secondary)]">
                Ukuran
              </th>
              <th scope="col" className="px-3 py-3 text-xs font-semibold text-[var(--text-secondary)]">
                Diunduh
              </th>
              <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-[var(--text-secondary)] md:px-5">
                Aksi
              </th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-5 py-14 text-center">
                  {history.length === 0 ? (
                    <>
                      <p className="text-base font-semibold text-[var(--text-primary)]">Belum ada riwayat unduhan</p>
                      <p className="mt-1 text-sm text-[var(--text-secondary)]">
                        Unduhan yang berhasil akan tersimpan otomatis di perangkat ini.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-base font-semibold text-[var(--text-primary)]">Tidak ada riwayat yang cocok</p>
                      <p className="mt-1 text-sm text-[var(--text-secondary)]">
                        Ubah kata pencarian atau pilih platform lain.
                      </p>
                    </>
                  )}
                </td>
              </tr>
            ) : (
              filtered.map((item) => (
                <tr key={item.id} className="history-row border-b border-[var(--border)] last:border-b-0">
                  <td className="px-4 py-3 md:px-5">
                    <div className="h-10 w-14 overflow-hidden bg-[var(--background)]">
                      <img
                        src={item.thumbnailUrl || PLACEHOLDER_IMAGE}
                        alt=""
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        onError={(event) => fallbackThumbnail(event.currentTarget)}
                        className="h-full w-full object-cover"
                      />
                    </div>
                  </td>
                  <td className="max-w-[280px] px-3 py-3">
                    <p className="line-clamp-2 text-sm font-medium leading-5 text-[var(--text-primary)]">
                      {item.title}
                    </p>
                    <p className="mt-0.5 line-clamp-1 text-xs text-[var(--text-secondary)]">{item.author}</p>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-sm text-[var(--text-secondary)]">
                    {platformLabel(item.platform)}
                  </td>
                  <td className="mono whitespace-nowrap px-3 py-3 text-[13px] text-[var(--text-primary)]">
                    {item.formatLabel}
                  </td>
                  <td className="mono whitespace-nowrap px-3 py-3 text-[13px] text-[var(--text-secondary)]">
                    {item.fileSizeLabel}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3">
                    <p className="text-sm text-[var(--text-primary)]">{formatRelativeTime(item.downloadedAt)}</p>
                    <p className="mono mt-0.5 text-[11px] text-[var(--text-secondary)]">
                      {formatAbsoluteTime(item.downloadedAt)}
                    </p>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right md:px-5">
                    <button
                      type="button"
                      onClick={() => handleRedownload(item)}
                      className="text-sm font-semibold text-[var(--text-primary)] hover:opacity-70"
                    >
                      Unduh Ulang
                    </button>
                    <span aria-hidden="true" className="mx-2 text-[var(--border)]">|</span>
                    <button
                      type="button"
                      onClick={() => handleRemove(item.id)}
                      className="text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--danger)]"
                    >
                      Hapus
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
