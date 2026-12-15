import { useEffect, useState } from 'react';
import { formatBytes, formatDuration } from '../lib/format';
import { platformLabel } from '../lib/platform';
import type { DownloadUiState, MediaInspectResult } from '../lib/types';

interface MusicResultCardProps {
  result: MediaInspectResult;
  downloadState: DownloadUiState;
  autoDownloadHd: boolean;
  onDownloadMp3: () => void;
  onRetry: () => void;
}

const PLACEHOLDER_IMAGE = `${import.meta.env.BASE_URL}placeholder.svg`;

function canFallbackImage(image: HTMLImageElement): void {
  if (image.dataset.fallback === '1') return;
  image.dataset.fallback = '1';
  image.src = PLACEHOLDER_IMAGE;
}

/**
 * Kartu pratinjau lagu untuk YouTube Music & Spotify (MP3 320kbps + cover).
 */
export function MusicResultCard({
  result,
  downloadState,
  autoDownloadHd,
  onDownloadMp3,
  onRetry,
}: MusicResultCardProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const audioFormat = result.availableFormats.find((format) => format.type === 'audio');
  const isDownloading = downloadState.status === 'downloading';
  const isAudioDownloading = isDownloading && downloadState.mode !== 'edited';
  const tagged = result.platform === 'spotify' || result.platform === 'youtube-music';

  useEffect(() => {
    setImageFailed(false);
  }, [result.id]);

  return (
    <article className="surface-card mt-6 overflow-hidden" aria-label="Hasil pemeriksaan lagu">
      <div className="grid gap-0 md:grid-cols-[280px_1fr]">
        <div className="bg-[var(--background)] p-4 md:border-r md:border-[var(--border)] md:p-5">
          <div className="mx-auto aspect-square w-full max-w-[280px] overflow-hidden rounded-md border border-[var(--border)] bg-[var(--border)]/40">
            <img
              src={imageFailed || !result.thumbnailUrl ? PLACEHOLDER_IMAGE : result.thumbnailUrl}
              alt={`Cover: ${result.title}`}
              referrerPolicy="no-referrer"
              loading="lazy"
              onError={(event) => {
                setImageFailed(true);
                canFallbackImage(event.currentTarget);
              }}
              className="h-full w-full object-cover"
            />
          </div>
        </div>

        <div className="p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <p className="text-xs font-bold uppercase tracking-[0.08em] text-[var(--accent)]">
              {platformLabel(result.platform)} · Audio
            </p>
            {autoDownloadHd ? (
              <p className="text-xs font-medium text-[var(--text-secondary)]">MP3 otomatis aktif</p>
            ) : null}
          </div>

          <h2 className="mt-2 text-balance text-xl font-semibold leading-snug text-[var(--text-primary)] md:text-2xl">
            {result.title}
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {result.author}
            {result.album ? ` · ${result.album}` : ''}
          </p>

          <p className="mono mt-3 text-[13px] leading-6 text-[var(--text-secondary)]">
            <span>MP3 320kbps</span>
            <span aria-hidden="true"> · </span>
            <span>{formatDuration(result.durationSeconds)}</span>
            <span aria-hidden="true"> · </span>
            <span>{formatBytes(audioFormat?.approxSizeBytes ?? 0)}</span>
            {tagged ? (
              <>
                <span aria-hidden="true"> · </span>
                <span>Cover + tag ID3</span>
              </>
            ) : null}
          </p>

          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <p className="text-xs leading-5 text-[var(--text-secondary)]">
                {result.platform === 'spotify'
                  ? 'Audio Spotify dicocokkan otomatis dengan tag judul, artis, album, dan sampul resmi.'
                  : 'Audio diambil dari YouTube Music lalu disematkan sampul dan tag ID3.'}
              </p>
            </div>
            <button
              type="button"
              onClick={onDownloadMp3}
              disabled={isDownloading}
              className="btn-primary min-h-[44px] w-full whitespace-nowrap text-sm sm:h-10 sm:min-h-0 sm:w-auto"
            >
              {isAudioDownloading
                ? downloadState.stage === 'preparing'
                  ? 'Mencari & menyematkan cover…'
                  : 'Mengunduh…'
                : 'Unduh MP3 (320kbps + Cover)'}
            </button>
          </div>

          {result.warning ? (
            <p className="mt-3 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--text-secondary)]">
              {result.warning}
            </p>
          ) : null}

          <div className="mt-3 min-h-5" aria-live="polite">
            {isDownloading ? (
              <p className="mono text-[13px] text-[var(--text-secondary)]">
                Menyiapkan audio, cover, dan tag ID3…
              </p>
            ) : null}
            {downloadState.status === 'done' ? (
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                <p className="mono text-[13px] font-medium text-[var(--success)]">
                  {downloadState.manualSaveRequired && downloadState.downloadUrl
                    ? 'Siap disimpan — ketuk tombol jika unduhan belum mulai'
                    : 'Unduhan MP3 dimulai — cek folder Unduhan perangkat Anda.'}
                </p>
                {downloadState.manualSaveRequired && downloadState.downloadUrl ? (
                  <a
                    href={downloadState.downloadUrl}
                    download={downloadState.filename || true}
                    rel="noopener"
                    className="btn-primary min-h-[44px] w-full whitespace-nowrap text-sm sm:h-10 sm:min-h-0 sm:w-auto"
                  >
                    Simpan Audio MP3 Sekarang
                  </a>
                ) : null}
              </div>
            ) : null}
            {downloadState.status === 'failed' ? (
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="font-medium text-[var(--danger)]">Gagal.</span>
                <span className="text-[var(--text-secondary)]">{downloadState.error}</span>
                <button
                  type="button"
                  onClick={onRetry}
                  className="font-semibold text-[var(--text-primary)] underline underline-offset-4 hover:opacity-70"
                >
                  Coba Lagi
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  );
}
