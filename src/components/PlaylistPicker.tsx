import { useState } from 'react';
import { formatDuration } from '../lib/format';
import { platformLabel } from '../lib/platform';
import type { PlaylistResult } from '../lib/types';

interface PlaylistPickerProps {
  playlist: PlaylistResult;
  onAddSelected: (urls: string[]) => void;
  onClose: () => void;
}

export function PlaylistPicker({ playlist, onAddSelected, onClose }: PlaylistPickerProps) {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(playlist.items.slice(0, 5).map((item) => item.url)),
  );
  const isMusic = playlist.platform === 'spotify' || playlist.platform === 'youtube-music';
  const itemUnit = isMusic ? 'lagu' : 'video';
  const sourceLabel = platformLabel(playlist.platform);

  const toggle = (url: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  return (
    <section className="surface-card mt-6 overflow-hidden" aria-label={`Daftar ${sourceLabel}`}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] p-5 md:p-6">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-[0.08em] text-[var(--accent)]">
            {sourceLabel} · maks. {playlist.items.length} {itemUnit}
          </p>
          <h2 className="mt-2 text-balance text-xl font-semibold leading-snug text-[var(--text-primary)]">
            {playlist.title}
          </h2>
          <p className="mono mt-1.5 text-[13px] text-[var(--text-secondary)]">
            {selected.size} dari {playlist.items.length} {itemUnit} dipilih
          </p>
        </div>
        <button type="button" onClick={onClose} className="btn-outline h-9 px-3 text-xs">
          Tutup Playlist
        </button>
      </div>

      <div className="max-h-[420px] divide-y divide-[var(--border)] overflow-y-auto">
        {playlist.items.map((item, index) => {
          const checked = selected.has(item.url);
          return (
            <label
              key={item.id}
              className="flex cursor-pointer items-center gap-3 px-5 py-3 transition-colors hover:bg-[var(--surface-hover)] md:px-6"
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggle(item.url)}
                className="h-4 w-4 shrink-0 accent-[var(--accent)]"
              />
              <span className="mono w-5 shrink-0 text-xs text-[var(--text-secondary)]">
                {index + 1}
              </span>
              {item.thumbnailUrl ? (
                <img
                  src={item.thumbnailUrl}
                  alt=""
                  aria-hidden="true"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="h-12 w-20 shrink-0 rounded border border-[var(--border)] object-cover"
                />
              ) : (
                <span className="h-12 w-20 shrink-0 rounded border border-[var(--border)] bg-[var(--background)]" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-[var(--text-primary)]">
                  {item.title}
                </span>
                <span className="mono block truncate text-xs text-[var(--text-secondary)]">
                  {item.author}
                  {item.durationSeconds > 0 ? ` · ${formatDuration(item.durationSeconds)}` : ''}
                </span>
              </span>
            </label>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] p-5 md:px-6">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setSelected(new Set(playlist.items.map((item) => item.url)))}
            className="btn-outline h-9 px-3 text-xs"
          >
            Pilih Semua
          </button>
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            disabled={selected.size === 0}
            className="btn-outline h-9 px-3 text-xs"
          >
            Kosongkan
          </button>
        </div>
        <button
          type="button"
          onClick={() => {
            const urls = playlist.items
              .filter((item) => selected.has(item.url))
              .map((item) => item.url);
            if (urls.length > 0) onAddSelected(urls);
          }}
          disabled={selected.size === 0}
          className="btn-primary h-10 px-4 text-sm"
        >
          Masukkan ke Antrean ({selected.size})
        </button>
      </div>
    </section>
  );
}
