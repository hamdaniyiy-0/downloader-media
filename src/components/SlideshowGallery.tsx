import { useState } from 'react';
import { formatBytes, formatDuration, sanitizeFilename } from '../lib/format';
import { platformLabel } from '../lib/platform';
import {
  buildImageDownloadUrl,
  buildImagePreviewUrl,
  buildZipDownloadUrl,
} from '../lib/download';
import type { DownloadUiState, MediaInspectResult } from '../lib/types';

const PLACEHOLDER_IMAGE = `${import.meta.env.BASE_URL}placeholder.svg`;

interface SlideshowGalleryProps {
  result: MediaInspectResult;
  downloadState: DownloadUiState;
  onDownloadMp3: () => void;
  onRetry: () => void;
}

export function SlideshowGallery({
  result,
  downloadState,
  onDownloadMp3,
  onRetry,
}: SlideshowGalleryProps) {
  const images = result.images ?? [];
  const audioFormat = result.availableFormats.find((format) => format.type === 'audio');
  const hasAudio = Boolean(result.audioUrl) || Boolean(audioFormat);
  const isAudioDownloading = downloadState.status === 'downloading' && downloadState.mode === 'mp3';
  const baseName = sanitizeFilename(result.title, '.zip').replace(/\.zip$/, '') || 'mediavault-foto';
  const [broken, setBroken] = useState<Record<number, boolean>>({});

  return (
    <article className="surface-card mt-6 overflow-hidden" aria-label="Hasil pemeriksaan foto">
      <div className="border-b border-[var(--border)] p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[0.08em] text-[var(--accent)]">
              Slideshow · {images.length} Foto
            </p>
            <h2 className="mt-2 text-balance text-xl font-semibold leading-snug text-[var(--text-primary)] md:text-2xl">
              {result.title}
            </h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{result.author}</p>
            <p className="mono mt-2 text-[13px] leading-6 text-[var(--text-secondary)]">
              <span>{platformLabel(result.platform)}</span>
              {result.durationSeconds > 0 ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span>{formatDuration(result.durationSeconds)}</span>
                </>
              ) : null}
              <span aria-hidden="true"> · </span>
              <span>{images.length} gambar HD</span>
            </p>
          </div>
          <a
            href={result.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-outline h-9 shrink-0 whitespace-nowrap px-3 text-xs"
          >
            Buka Sumber ↗
          </a>
        </div>

        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <a
            href={buildZipDownloadUrl(result.sourceUrl)}
            download={`${baseName}.zip`}
            rel="noopener"
            className="btn-primary h-10 justify-center whitespace-nowrap text-sm"
          >
            Unduh Semua Foto (ZIP)
          </a>
          {hasAudio ? (
            <button
              type="button"
              onClick={onDownloadMp3}
              disabled={downloadState.status === 'downloading'}
              className="btn-outline h-10 justify-center whitespace-nowrap text-sm"
            >
              {isAudioDownloading ? 'Mengunduh lagu…' : 'Unduh Lagu (MP3)'}
            </button>
          ) : null}
        </div>

        {downloadState.status === 'downloading' ? (
          <p className="mono mt-3 text-[13px] text-[var(--text-secondary)]">
            {downloadState.mode === 'mp3' ? 'Mengunduh lagu…' : 'Memproses…'}
          </p>
        ) : null}
        {downloadState.status === 'failed' ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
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
        {downloadState.status === 'done' && downloadState.mode === 'mp3' && downloadState.downloadUrl ? (
          <a
            href={downloadState.downloadUrl}
            download={downloadState.filename || true}
            rel="noopener"
            className="btn-primary mt-3 inline-flex h-9 items-center px-3 text-xs"
          >
            Simpan Lagu MP3 Sekarang
          </a>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3 p-5 sm:grid-cols-3 md:p-6 lg:grid-cols-4">
        {images.map((imageUrl, index) => (
          <figure
            key={`${imageUrl}-${index}`}
            className="group relative overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--background)]"
          >
            <div className="aspect-square w-full overflow-hidden">
              <img
                src={broken[index] ? PLACEHOLDER_IMAGE : buildImagePreviewUrl(imageUrl)}
                alt={`Foto ${index + 1} dari ${images.length}: ${result.title}`}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setBroken((prev) => ({ ...prev, [index]: true }))}
                className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
              />
            </div>
            <figcaption className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface)] px-2.5 py-2">
              <span className="mono text-[11px] font-medium text-[var(--text-secondary)]">
                Foto {index + 1}
              </span>
              <a
                href={buildImageDownloadUrl(imageUrl, `${baseName}-${index + 1}`)}
                download
                rel="noopener"
                className="text-[11px] font-semibold text-[var(--accent)] underline underline-offset-2 hover:opacity-75"
              >
                Unduh
              </a>
            </figcaption>
          </figure>
        ))}
      </div>

      <div className="border-t border-[var(--border)] px-5 pb-5 pt-3 md:px-6 md:pb-6">
        <p className="text-xs leading-5 text-[var(--text-secondary)]">
          Foto diambil lewat proxy server agar aman dari blokir CORS/403. ZIP berisi semua foto
          dengan penomoran urut.
          {audioFormat
            ? ` Estimasi audio: ${formatBytes(audioFormat.approxSizeBytes)}.`
            : ''}
        </p>
      </div>
    </article>
  );
}
