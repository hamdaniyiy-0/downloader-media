import { useEffect, useState } from 'react';
import { formatBytes, formatDuration } from '../lib/format';
import { createCompressEdits } from '../lib/compress';
import { platformLabel } from '../lib/platform';
import type { DownloadUiState, MediaInspectResult, VideoEditOptions, VideoFormat } from '../lib/types';
import { CompressSettings } from './CompressSettings';
import { ShareResultCard } from './ShareResultCard';
import { SlideshowGallery } from './SlideshowGallery';
import { VideoEditorPanel } from './VideoEditorPanel';

interface ResultCardProps {
  result: MediaInspectResult;
  selectedFormat: VideoFormat;
  downloadState: DownloadUiState;
  autoDownloadHd: boolean;
  editorOpen: boolean;
  onToggleEditor: () => void;
  onSelectFormat: (formatId: string) => void;
  onDownloadVideo: () => void;
  onDownloadMp3: () => void;
  onDownloadEdited: (edits: VideoEditOptions) => void;
  onCancelEdited: () => void;
  onRetry: () => void;
}

const PLACEHOLDER_IMAGE = `${import.meta.env.BASE_URL}placeholder.svg`;

function canFallbackImage(image: HTMLImageElement): boolean {
  if (image.dataset.fallback === '1') return false;
  image.dataset.fallback = '1';
  image.src = PLACEHOLDER_IMAGE;
  return true;
}

export function ResultCard({
  result,
  selectedFormat,
  downloadState,
  autoDownloadHd,
  editorOpen,
  onToggleEditor,
  onSelectFormat,
  onDownloadVideo,
  onDownloadMp3,
  onDownloadEdited,
  onCancelEdited,
  onRetry,
}: ResultCardProps) {
  const [previewFailed, setPreviewFailed] = useState(false);
  const [quickTargetMb, setQuickTargetMb] = useState<number | null>(null);
  const [quickWaHd, setQuickWaHd] = useState(false);
  const [quickKeepOriginal, setQuickKeepOriginal] = useState(false);
  const [quickEnhancePreset, setQuickEnhancePreset] = useState<VideoEditOptions['enhancePreset']>('none');
  const [quickUpscaleTarget, setQuickUpscaleTarget] = useState<VideoEditOptions['upscaleTarget']>('original');

  useEffect(() => {
    setPreviewFailed(false);
  }, [result.id]);

  const videoFormats = result.availableFormats.filter(
    (format): format is VideoFormat => format.type === 'video',
  );
  const isYouTube = result.platform === 'youtube';
  const height = Number.parseInt(selectedFormat.label, 10);
  const quality = Number.isFinite(height) && height >= 720 ? 'HD' : 'SD';
  const resolutionTag = selectedFormat.label.replace(' MP4', '');
  const isDownloading = downloadState.status === 'downloading';
  const isVideoDownloading = isDownloading && downloadState.mode === 'hd';
  const isAudioDownloading = isDownloading && downloadState.mode === 'mp3';
  const isEditDownloading = isDownloading && downloadState.mode === 'edited';
  const showVideoPreview = Boolean(result.previewUrl) && !previewFailed;

  if (result.mediaType === 'images' && (result.images?.length ?? 0) > 0) {
    return (
      <SlideshowGallery
        result={result}
        downloadState={downloadState}
        onDownloadMp3={onDownloadMp3}
        onRetry={onRetry}
      />
    );
  }

  return (
    <article className="surface-card mt-6 overflow-hidden" aria-label="Hasil pemeriksaan video">
      <div className="grid gap-0 md:grid-cols-[280px_1fr]">
        <div className="bg-[var(--background)] md:border-r md:border-[var(--border)]">
          <div className="aspect-video w-full overflow-hidden bg-[var(--border)]/45 md:aspect-auto md:h-full md:min-h-[220px]">
            {showVideoPreview ? (
              <video
                key={result.id}
                src={result.previewUrl}
                poster={result.thumbnailUrl || undefined}
                controls
                preload="metadata"
                playsInline
                onError={() => setPreviewFailed(true)}
                className="h-full w-full bg-black object-contain"
              />
            ) : (
              <a
                href={result.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Buka video sumber di tab baru"
                className="group relative block h-full w-full"
              >
                <img
                  src={result.thumbnailUrl || PLACEHOLDER_IMAGE}
                  alt={`Thumbnail: ${result.title}`}
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  onError={(event) => {
                    canFallbackImage(event.currentTarget);
                  }}
                  className="h-full w-full object-cover transition-opacity group-hover:opacity-90"
                />
                <span className="mono absolute bottom-2 right-2 rounded border border-[var(--border)] bg-[var(--surface)]/95 px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)]">
                  Buka tautan ↗
                </span>
              </a>
            )}
          </div>
        </div>

        <div className="p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <p className="text-xs font-bold uppercase tracking-[0.08em] text-[var(--text-primary)]">
              {isYouTube ? `${quality} · ${resolutionTag} terpilih` : 'Kualitas HD (Otomatis)'}
            </p>
            {autoDownloadHd ? (
              <p className="text-xs font-medium text-[var(--text-secondary)]">HD otomatis aktif</p>
            ) : null}
          </div>

          <h2 className="mt-2 text-balance text-xl font-semibold leading-snug text-[var(--text-primary)] md:text-2xl">
            {result.title}
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">{result.author}</p>

          <p className="mono mt-3 text-[13px] leading-6 text-[var(--text-secondary)]">
            <span>{platformLabel(result.platform)}</span>
            <span aria-hidden="true"> · </span>
            <span>{formatDuration(result.durationSeconds)}</span>
            <span aria-hidden="true"> · </span>
            <span>{selectedFormat.resolution}</span>
            <span aria-hidden="true"> · </span>
            <span>{formatBytes(selectedFormat.approxSizeBytes)}</span>
          </p>

          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end">
            {isYouTube ? (
              <div className="w-full sm:max-w-[240px]">
                <label
                  htmlFor="format-select"
                  className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]"
                >
                  Resolusi video
                </label>
                <select
                  id="format-select"
                  value={selectedFormat.formatId}
                  onChange={(event) => onSelectFormat(event.target.value)}
                  disabled={isDownloading}
                  className="select-control"
                >
                  {videoFormats.map((format) => {
                    const sizeText =
                      format.approxSizeBytes > 0 ? ` (${formatBytes(format.approxSizeBytes)})` : '';
                    return (
                      <option key={format.formatId} value={format.formatId}>
                        {format.label} — {format.resolution}
                        {sizeText}
                      </option>
                    );
                  })}
                </select>
              </div>
            ) : (
              <div className="w-full sm:max-w-[240px]">
                <span className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]">
                  Kualitas video
                </span>
                <p className="flex h-10 items-center rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-sm font-medium text-[var(--text-primary)]">
                  Kualitas HD (Otomatis)
                </p>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:ml-auto sm:flex-row sm:flex-wrap sm:justify-end">
              <button
                type="button"
                onClick={onDownloadVideo}
                disabled={isDownloading}
                className="btn-primary min-h-[44px] w-full whitespace-nowrap text-sm sm:h-10 sm:min-h-0 sm:w-auto"
              >
                {isVideoDownloading
                  ? 'Mengunduh…'
                  : isYouTube
                    ? downloadState.status === 'done'
                      ? `Unduh Ulang (${resolutionTag})`
                      : `Unduh Video (${resolutionTag})`
                    : downloadState.status === 'done'
                      ? 'Unduh Ulang HD'
                      : 'Unduh Video HD'}
              </button>
              <button
                type="button"
                onClick={onToggleEditor}
                disabled={isDownloading}
                aria-expanded={editorOpen}
                className={`btn-outline min-h-[44px] w-full whitespace-nowrap text-sm sm:h-10 sm:min-h-0 sm:w-auto ${
                  editorOpen ? 'border-[var(--accent)] text-[var(--accent)]' : ''
                }`}
              >
                {editorOpen ? 'Tutup Editor' : 'Edit Sebelum Unduh'}
              </button>
              <button
                type="button"
                onClick={onDownloadMp3}
                disabled={isDownloading}
                className="btn-outline min-h-[44px] w-full whitespace-nowrap text-sm sm:h-10 sm:min-h-0 sm:w-auto"
              >
                {isAudioDownloading ? 'Mengunduh…' : 'Unduh Audio MP3'}
              </button>
            </div>
          </div>

          <div className="mt-4">
            <CompressSettings
              idPrefix="quick"
              targetSizeMb={quickTargetMb}
              waHdOptimize={quickWaHd}
              keepOriginalResolution={quickKeepOriginal}
              enhancePreset={quickEnhancePreset}
              upscaleTarget={quickUpscaleTarget}
              durationSeconds={result.durationSeconds}
              disabled={isDownloading}
              onChange={(patch) => {
                if (patch.targetSizeMb !== undefined) setQuickTargetMb(patch.targetSizeMb);
                if (patch.waHdOptimize !== undefined) setQuickWaHd(patch.waHdOptimize);
                if (patch.keepOriginalResolution !== undefined) {
                  setQuickKeepOriginal(patch.keepOriginalResolution);
                }
                if (patch.enhancePreset !== undefined) setQuickEnhancePreset(patch.enhancePreset);
                if (patch.upscaleTarget !== undefined) setQuickUpscaleTarget(patch.upscaleTarget);
              }}
            />
            <button
              type="button"
              onClick={() =>
                onDownloadEdited(
                  createCompressEdits(
                    result,
                    isYouTube ? selectedFormat.formatId : undefined,
                    {
                      targetSizeMb: quickTargetMb,
                      waHdOptimize: quickWaHd,
                      keepOriginalResolution: quickKeepOriginal,
                      enhancePreset: quickEnhancePreset,
                      upscaleTarget: quickUpscaleTarget,
                    },
                  ),
                )
              }
              disabled={
                isDownloading ||
                (!quickWaHd &&
                  quickTargetMb === null &&
                  quickEnhancePreset === 'none' &&
                  quickUpscaleTarget === 'original')
              }
              className="btn-primary mt-2 min-h-[44px] w-full text-sm sm:h-10 sm:min-h-0"
            >
              {isEditDownloading
                ? 'Memproses kompres…'
                : quickTargetMb
                  ? `Kompres ke ${quickTargetMb} MB${quickWaHd ? ' + WhatsApp HD' : ''}`
                  : 'Kompres & Unduh'}
            </button>
          </div>

          {result.warning ? (
            <p className="mt-3 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--text-secondary)]">
              {result.warning}
            </p>
          ) : null}

          <div className="mt-3 min-h-5" aria-live="polite">
            {downloadState.status === 'downloading' ? (
              <p className="mono text-[13px] text-[var(--text-secondary)]">
                {isEditDownloading
                  ? downloadState.stage === 'preparing'
                    ? 'Menyiapkan video sumber…'
                    : downloadState.stage === 'downloading'
                      ? 'Mengunduh hasil edit…'
                      : `Memproses FFmpeg${
                          typeof downloadState.progress === 'number' && downloadState.progress > 0
                            ? ` ${downloadState.progress}%`
                            : ''
                        }…`
                  : 'Mengunduh…'}
              </p>
            ) : null}
            {downloadState.status === 'done' && downloadState.mode === 'edited' ? (
              downloadState.shareFile && downloadState.downloadUrl ? (
                <ShareResultCard
                  file={downloadState.shareFile}
                  downloadUrl={downloadState.downloadUrl}
                  title={result.title}
                  filename={downloadState.filename}
                  originalSizeBytes={
                    downloadState.originalSizeBytes ??
                    (selectedFormat.approxSizeBytes > 0 ? selectedFormat.approxSizeBytes : undefined)
                  }
                  outputResolution={downloadState.outputResolution}
                  outputBitrateKbps={downloadState.outputBitrateKbps}
                  sourceResolution={downloadState.sourceResolution ?? resolutionTag}
                />
              ) : null
            ) : downloadState.status === 'done' ? (
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                <p className="mono text-[13px] font-medium text-[var(--success)]">
                  {downloadState.manualSaveRequired && downloadState.downloadUrl
                    ? 'Siap disimpan — ketuk tombol jika unduhan belum mulai'
                    : 'Unduhan dimulai — cek folder Unduhan perangkat Anda.'}
                </p>
                {downloadState.manualSaveRequired && downloadState.downloadUrl ? (
                  <a
                    href={downloadState.downloadUrl}
                    download={downloadState.filename || true}
                    rel="noopener"
                    className="btn-primary h-10 whitespace-nowrap text-sm"
                  >
                    {downloadState.mode === 'mp3'
                      ? 'Simpan Audio MP3 Sekarang'
                      : 'Simpan Video HD Sekarang'}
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

      {editorOpen ? (
        <div className="px-5 pb-5 md:px-6 md:pb-6">
          <VideoEditorPanel
            result={result}
            formatId={result.platform === 'youtube' ? selectedFormat.formatId : undefined}
            downloadState={downloadState}
            onApplyAndDownload={onDownloadEdited}
            onCancelDownload={onCancelEdited}
            onClose={onToggleEditor}
          />
        </div>
      ) : null}
    </article>
  );
}
