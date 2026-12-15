import { useEffect, useMemo, useRef, useState } from 'react';
import { getApiUrl } from '../lib/api';
import { DownloadError, requestFrameDownload } from '../lib/download';
import { CompressSettings } from './CompressSettings';
import type {
  AspectRatioPreset,
  AudioFadeSeconds,
  ColorPreset,
  DownloadUiState,
  EditOutputFormat,
  FitMode,
  MediaInspectResult,
  OverlayColor,
  OverlayPosition,
  OverlaySize,
  PadStyle,
  PlaybackSpeed,
  RotationDegrees,
  VideoEditOptions,
} from '../lib/types';

interface VideoEditorPanelProps {
  result: MediaInspectResult;
  formatId?: string;
  downloadState: DownloadUiState;
  /** Override sumber pratinjau (dipakai untuk video upload lokal). */
  previewSrcOverride?: string;
  onApplyAndDownload: (edits: VideoEditOptions) => void;
  onCancelDownload: () => void;
  onClose: () => void;
}

const ASPECT_OPTIONS: Array<{ value: AspectRatioPreset; label: string; hint: string }> = [
  { value: 'original', label: 'Asli', hint: 'Rasio bawaan' },
  { value: '9:16', label: '9:16', hint: 'TikTok / Reels' },
  { value: '1:1', label: '1:1', hint: 'Feed' },
  { value: '16:9', label: '16:9', hint: 'YouTube' },
];

const ROTATION_OPTIONS: RotationDegrees[] = [0, 90, 180, 270];
const SPEED_OPTIONS: PlaybackSpeed[] = [0.5, 1, 1.25, 1.5, 2];
const AUDIO_FADE_OPTIONS: Array<{ value: AudioFadeSeconds; label: string }> = [
  { value: 0, label: 'Mati' },
  { value: 0.5, label: '0.5 dtk' },
  { value: 1, label: '1 dtk' },
];
const COLOR_PRESETS: Array<{
  value: ColorPreset;
  label: string;
  brightness: number;
  contrast: number;
  saturation: number;
}> = [
  { value: 'normal', label: 'Normal', brightness: 0, contrast: 100, saturation: 100 },
  { value: 'vivid', label: 'Vivid', brightness: 4, contrast: 112, saturation: 132 },
  { value: 'warm', label: 'Warm', brightness: 2, contrast: 104, saturation: 112 },
  { value: 'bw', label: 'B&W', brightness: 0, contrast: 108, saturation: 0 },
];
const OVERLAY_COLOR_OPTIONS: Array<{ value: OverlayColor; label: string; swatchClass: string }> = [
  { value: 'white', label: 'Putih', swatchClass: 'bg-white text-slate-900 border-slate-300' },
  { value: 'yellow', label: 'Kuning', swatchClass: 'bg-yellow-300 text-slate-900 border-yellow-400' },
  { value: 'black', label: 'Hitam', swatchClass: 'bg-slate-900 text-white border-slate-700' },
  { value: 'red', label: 'Merah', swatchClass: 'bg-red-500 text-white border-red-600' },
];
const OUTPUT_FORMAT_OPTIONS: Array<{ value: EditOutputFormat; label: string }> = [
  { value: 'original', label: 'Asli / HD Tertinggi (MP4)' },
  { value: '1080p', label: '1080p MP4' },
  { value: '720p', label: '720p MP4' },
  { value: 'mp3', label: 'Audio Saja (MP3 320kbps)' },
  { value: 'gif', label: 'GIF Animasi (maks. 12 dtk, 640px)' },
  { value: 'webp', label: 'Sticker WebP Animasi (maks. 12 dtk, 512px)' },
];

const MAX_ANIMATED_SECONDS = 12;

function createDefaultEdits(durationSeconds: number): VideoEditOptions {
  const safeDuration = Math.max(1, Math.round(durationSeconds || 60));
  return {
    startSeconds: 0,
    endSeconds: safeDuration,
    aspectRatio: 'original',
    fitMode: 'fill',
    padStyle: 'blur',
    cropFocusPercent: 50,
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    speed: 1,
    muted: false,
    volumePercent: 100,
    audioFadeSeconds: 0,
    colorPreset: 'normal',
    brightness: 0,
    contrast: 100,
    saturation: 100,
    overlayText: '',
    overlayPosition: 'bottom-left',
    overlaySize: 'md',
    overlayColor: 'white',
    overlayBg: true,
    outputFormat: 'original',
    targetSizeMb: null,
    waHdOptimize: false,
    autoScale: true,
    keepOriginalResolution: false,
    enhancePreset: 'none',
    upscaleTarget: 'original',
  };
}

function formatTimecode(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

function parseTimecode(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const val = Number.parseInt(trimmed, 10);
    return Number.isFinite(val) ? val : null;
  }
  const parts = trimmed.split(':').map((part) => Number(part));
  if (parts.some((part) => !Number.isInteger(part) || part < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = parts;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  }
  return null;
}

function aspectContainerClass(ratio: AspectRatioPreset): string {
  switch (ratio) {
    case '9:16':
      return 'w-full max-w-[202px] aspect-[9/16] mx-auto';
    case '1:1':
      return 'w-full max-w-[320px] aspect-square mx-auto';
    case '16:9':
      return 'aspect-video w-full';
    default:
      return 'aspect-video w-full';
  }
}

function overlayPositionClass(position: OverlayPosition): string {
  switch (position) {
    case 'bottom-left':
      return 'bottom-3 left-3 text-left';
    case 'bottom-right':
      return 'bottom-3 right-3 text-right';
    case 'top-center':
      return 'top-3 left-1/2 -translate-x-1/2 text-center';
  }
}

function overlaySizeClass(size: OverlaySize): string {
  switch (size) {
    case 'sm':
      return 'text-xs';
    case 'md':
      return 'text-sm';
    case 'lg':
      return 'text-base';
  }
}

function overlayTextColorClass(color: OverlayColor): string {
  switch (color) {
    case 'white':
      return 'text-white';
    case 'yellow':
      return 'text-yellow-300';
    case 'black':
      return 'text-slate-950';
    case 'red':
      return 'text-red-500';
  }
}

function stageLabel(downloadState: DownloadUiState): string {
  if (downloadState.status !== 'downloading' || !downloadState.mode) {
    return 'Terapkan & Unduh';
  }
  if (downloadState.mode === 'edited') {
    const pct =
      typeof downloadState.progress === 'number' && downloadState.progress > 0
        ? ` ${downloadState.progress}%`
        : '';
    switch (downloadState.stage) {
      case 'preparing':
        return 'Menyiapkan sumber…';
      case 'processing':
        return `Memproses FFmpeg${pct}…`;
      case 'downloading':
        return 'Mengunduh hasil edit…';
      default:
        return `Memproses FFmpeg${pct}…`;
    }
  }
  return 'Mengunduh…';
}

export function VideoEditorPanel({
  result,
  formatId,
  downloadState,
  previewSrcOverride,
  onApplyAndDownload,
  onCancelDownload,
  onClose,
}: VideoEditorPanelProps) {
  const maxDuration = Math.max(1, Math.round(result.durationSeconds || 60));
  const [edits, setEdits] = useState<VideoEditOptions>(() => createDefaultEdits(maxDuration));
  const [startInput, setStartInput] = useState(() => formatTimecode(0));
  const [endInput, setEndInput] = useState(() => formatTimecode(maxDuration));
  const [previewTime, setPreviewTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopTrim, setLoopTrim] = useState(true);
  const [previewStatus, setPreviewStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [previewReloadKey, setPreviewReloadKey] = useState(0);
  const [frameSaving, setFrameSaving] = useState(false);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [showAdvancedMobile, setShowAdvancedMobile] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const frameAbortRef = useRef<AbortController | null>(null);

  const previewSrc = useMemo(() => {
    if (previewSrcOverride) return previewSrcOverride;
    const base = getApiUrl(`/api/preview?url=${encodeURIComponent(result.sourceUrl)}`);
    return previewReloadKey > 0 ? `${base}&refresh=1&_t=${previewReloadKey}` : base;
  }, [previewSrcOverride, result.sourceUrl, previewReloadKey]);

  const syncVideoElementProperties = () => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = edits.speed;
    video.muted = edits.muted || edits.volumePercent === 0;
    video.volume = Math.min(1, Math.max(0, edits.volumePercent / 100));
  };

  useEffect(() => {
    const defaults = createDefaultEdits(maxDuration);
    setEdits(defaults);
    setStartInput(formatTimecode(defaults.startSeconds));
    setEndInput(formatTimecode(defaults.endSeconds));
    setPreviewTime(0);
    setIsPlaying(false);
    setLoopTrim(true);
    setPreviewStatus('loading');
    setPreviewReloadKey(0);
  }, [result.id, maxDuration]);

  useEffect(() => {
    syncVideoElementProperties();
  }, [edits.speed, edits.muted, edits.volumePercent]);

  const isBusy = downloadState.status === 'downloading';
  const isEditDownloading = isBusy && downloadState.mode === 'edited';

  const estimatedOutputDuration = useMemo(() => {
    const rawSpan = Math.max(0.1, edits.endSeconds - edits.startSeconds);
    return rawSpan / edits.speed;
  }, [edits.startSeconds, edits.endSeconds, edits.speed]);

  const mediaTransform = useMemo(() => {
    const scaleX = edits.flipHorizontal ? -1 : 1;
    const scaleY = edits.flipVertical ? -1 : 1;
    return `rotate(${edits.rotation}deg) scale(${scaleX}, ${scaleY})`;
  }, [edits.rotation, edits.flipHorizontal, edits.flipVertical]);

  const mediaCssFilter = useMemo(() => {
    const b = (1 + edits.brightness / 100).toFixed(2);
    const c = (edits.contrast / 100).toFixed(2);
    const s = edits.colorPreset === 'bw' ? '0' : (edits.saturation / 100).toFixed(2);
    const sepia = edits.colorPreset === 'warm' ? ' sepia(0.22)' : '';
    return `brightness(${b}) contrast(${c}) saturate(${s})${sepia}`;
  }, [edits.brightness, edits.contrast, edits.saturation, edits.colorPreset]);

  const previewSummary = useMemo(() => {
    const parts = [
      edits.aspectRatio === 'original' ? 'Rasio Asli' : `Rasio ${edits.aspectRatio}`,
      `${edits.rotation}°`,
    ];
    if (edits.flipHorizontal) parts.push('Balik H');
    if (edits.flipVertical) parts.push('Balik V');
    parts.push(`${edits.speed}x`);
    if (edits.muted || edits.volumePercent === 0) parts.push('Bisu');
    if (edits.outputFormat === 'mp3') parts.push('MP3');
    if (edits.outputFormat === 'gif') parts.push('GIF');
    if (edits.outputFormat === 'webp') parts.push('WebP');
    return parts.join(' · ');
  }, [
    edits.aspectRatio,
    edits.rotation,
    edits.flipHorizontal,
    edits.flipVertical,
    edits.speed,
    edits.muted,
    edits.volumePercent,
    edits.outputFormat,
  ]);

  const seekPreviewTo = (seconds: number) => {
    const clamped = Math.min(maxDuration, Math.max(0, seconds));
    setPreviewTime(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  const updateStartSeconds = (nextStart: number, seekToHandle = true) => {
    const clamped = Math.min(Math.max(0, Math.round(nextStart)), Math.max(0, edits.endSeconds - 1));
    setEdits((prev) => ({ ...prev, startSeconds: clamped }));
    setStartInput(formatTimecode(clamped));
    if (seekToHandle || previewTime < clamped) {
      seekPreviewTo(clamped);
    }
  };

  const updateEndSeconds = (nextEnd: number, seekToHandle = true) => {
    const clamped = Math.max(
      Math.min(maxDuration, Math.round(nextEnd)),
      Math.min(maxDuration, edits.startSeconds + 1),
    );
    setEdits((prev) => ({ ...prev, endSeconds: clamped }));
    setEndInput(formatTimecode(clamped));
    if (seekToHandle || previewTime > clamped) {
      seekPreviewTo(clamped);
    }
  };

  const handleStartInputBlur = () => {
    const parsed = parseTimecode(startInput);
    if (parsed === null) {
      setStartInput(formatTimecode(edits.startSeconds));
      return;
    }
    updateStartSeconds(parsed);
  };

  const handleEndInputBlur = () => {
    const parsed = parseTimecode(endInput);
    if (parsed === null) {
      setEndInput(formatTimecode(edits.endSeconds));
      return;
    }
    updateEndSeconds(parsed);
  };

  const handleTogglePlay = () => {
    const video = videoRef.current;
    if (!video || previewStatus !== 'ready') return;
    syncVideoElementProperties();
    if (video.paused) {
      if (video.currentTime < edits.startSeconds || video.currentTime >= edits.endSeconds) {
        video.currentTime = edits.startSeconds;
        setPreviewTime(edits.startSeconds);
      }
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  };

  const handleReloadPreview = () => {
    setIsPlaying(false);
    setPreviewStatus('loading');
    setPreviewReloadKey((prev) => prev + 1);
  };

  const handleReset = () => {
    const defaults = createDefaultEdits(maxDuration);
    setEdits(defaults);
    setStartInput(formatTimecode(defaults.startSeconds));
    setEndInput(formatTimecode(defaults.endSeconds));
    setLoopTrim(true);
    seekPreviewTo(0);
  };

  const applyPreset = (preset: 'reels' | 'ringtone') => {
    if (preset === 'reels') {
      setEdits((prev) => ({
        ...prev,
        aspectRatio: '9:16',
        fitMode: 'fill',
        colorPreset: 'vivid',
        brightness: 4,
        contrast: 112,
        saturation: 132,
        outputFormat: '1080p',
      }));
      return;
    }

    const ringtoneEnd = Math.min(maxDuration, Math.max(edits.startSeconds + 1, edits.startSeconds + 30));
    setEdits((prev) => ({
      ...prev,
      endSeconds: ringtoneEnd,
      outputFormat: 'mp3',
      muted: false,
      volumePercent: 100,
      audioFadeSeconds: 1,
    }));
    setEndInput(formatTimecode(ringtoneEnd));
  };

  const handleSaveFrame = async () => {
    if (frameSaving || isBusy) return;
    const controller = new AbortController();
    frameAbortRef.current = controller;
    setFrameSaving(true);
    setFrameError(null);

    try {
      const { blob, filename } = await requestFrameDownload({
        sourceUrl: result.sourceUrl,
        formatId,
        edits: { ...edits, endSeconds: Math.max(edits.startSeconds + 0.1, edits.endSeconds) },
        seconds: Math.round(previewTime * 100) / 100,
        signal: controller.signal,
      });
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    } catch (error) {
      if (error instanceof DownloadError && error.status === 499) return;
      setFrameError(
        error instanceof DownloadError
          ? error.message
          : 'Gagal mengambil frame video. Coba lagi beberapa saat lagi.',
      );
    } finally {
      if (frameAbortRef.current === controller) frameAbortRef.current = null;
      setFrameSaving(false);
    }
  };

  const handleVideoTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    const current = video.currentTime;
    setPreviewTime(current);

    if (video.paused) return;

    if (current >= edits.endSeconds) {
      if (loopTrim) {
        video.currentTime = edits.startSeconds;
        setPreviewTime(edits.startSeconds);
        void video.play().catch(() => undefined);
      } else {
        video.pause();
        video.currentTime = edits.endSeconds;
        setPreviewTime(edits.endSeconds);
      }
    } else if (loopTrim && current < edits.startSeconds - 0.25) {
      video.currentTime = edits.startSeconds;
      setPreviewTime(edits.startSeconds);
    }
  };

  const mediaFitClass =
    edits.aspectRatio === 'original' || edits.fitMode === 'fill'
      ? 'object-cover'
      : 'object-contain';

  const cropFocusStyle =
    edits.aspectRatio !== 'original' && edits.fitMode === 'fill'
      ? `${edits.cropFocusPercent}% ${edits.cropFocusPercent}%`
      : '50% 50%';

  const startPct = (edits.startSeconds / maxDuration) * 100;
  const endPct = (edits.endSeconds / maxDuration) * 100;
  const currentPct = Math.min(100, Math.max(0, (previewTime / maxDuration) * 100));

  return (
    <section
      className="mt-5 scroll-mt-28 border-t border-[var(--border)] pt-6"
      aria-label="Panel Edit Sebelum Unduh"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            Edit Sebelum Unduh
          </h3>
          <p className="text-xs text-[var(--text-secondary)]">
            Sesuaikan potongan waktu, rasio bingkai, fokus crop, warna, orientasi, audio, dan teks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="mono rounded border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-xs text-[var(--text-primary)]">
            Estimasi durasi: {formatTimecode(Math.round(estimatedOutputDuration))}
          </span>
          <button
            type="button"
            onClick={handleReset}
            disabled={isBusy}
            className="btn-outline h-8 px-3 text-xs"
          >
            Reset Edit
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="btn-outline h-8 px-3 text-xs"
          >
            Tutup
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        {/* Kolom Kiri: Pratinjau Interaktif & Timeline Dual-Handle */}
        <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-xs text-[var(--text-secondary)]">
            <span className="font-semibold text-[var(--text-primary)]">
              Pratinjau Langsung
            </span>
            <span className="mono">{previewSummary}</span>
          </div>

          <div className="flex min-h-[190px] items-center justify-center rounded-md border border-[var(--border)] bg-slate-950/95 p-2.5 md:min-h-[260px] md:p-3">
            <div
              className={`relative max-h-[42vh] overflow-hidden rounded bg-black md:max-h-none ${aspectContainerClass(edits.aspectRatio)}`}
            >
              {edits.aspectRatio !== 'original' && edits.fitMode === 'fit' && edits.padStyle === 'blur' ? (
                <img
                  src={result.thumbnailUrl || `${import.meta.env.BASE_URL}placeholder.svg`}
                  alt=""
                  aria-hidden="true"
                  referrerPolicy="no-referrer"
                  style={{ transform: `${mediaTransform} scale(1.15)`, filter: mediaCssFilter }}
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-55 blur-xl"
                />
              ) : null}

              {previewStatus !== 'error' ? (
                <video
                  key={previewSrc}
                  ref={videoRef}
                  src={previewSrc}
                  poster={result.thumbnailUrl || undefined}
                  playsInline
                  preload="metadata"
                  onClick={handleTogglePlay}
                  onLoadedMetadata={syncVideoElementProperties}
                  onCanPlay={() => setPreviewStatus('ready')}
                  onPlay={() => {
                    syncVideoElementProperties();
                    setIsPlaying(true);
                  }}
                  onPause={() => setIsPlaying(false)}
                  onTimeUpdate={handleVideoTimeUpdate}
                  onError={() => {
                    setIsPlaying(false);
                    setPreviewStatus('error');
                  }}
                  style={{
                    transform: mediaTransform,
                    filter: mediaCssFilter,
                    objectPosition: cropFocusStyle,
                  }}
                  className={`relative z-10 h-full w-full cursor-pointer transition-transform duration-150 ${mediaFitClass}`}
                />
              ) : (
                <div className="relative z-10 flex h-full w-full flex-col items-center justify-center gap-2.5 bg-slate-900/95 p-4 text-center">
                  <p className="text-xs font-medium text-red-300">
                    Pratinjau video gagal dimuat. Coba muat ulang stream pratinjau.
                  </p>
                  <button
                    type="button"
                    onClick={handleReloadPreview}
                    className="btn-outline h-8 border-white/30 bg-white/10 px-3 text-xs text-white hover:bg-white/20"
                  >
                    Muat Ulang Pratinjau
                  </button>
                </div>
              )}

              {/* Bingkai panduan crop non-interaktif */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-20 rounded border border-dashed border-white/45"
              />

              {previewStatus === 'loading' ? (
                <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/50">
                  <span className="rounded bg-black/75 px-3 py-1.5 text-xs font-medium text-white">
                    Menyiapkan pratinjau video…
                  </span>
                </div>
              ) : null}

              {previewStatus === 'ready' && !isPlaying ? (
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  aria-label="Putar pratinjau video"
                  className="absolute inset-0 z-20 flex items-center justify-center bg-black/20 transition-colors hover:bg-black/30"
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/75 text-white shadow-lg ring-1 ring-white/30">
                    <svg
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      className="ml-0.5 h-6 w-6"
                      aria-hidden="true"
                    >
                      <path d="M8 5v14l11-7z" />
                    </svg>
                  </span>
                </button>
              ) : null}

              {edits.overlayText.trim().length > 0 ? (
                <div
                  className={`pointer-events-none absolute z-30 max-w-[85%] rounded px-2.5 py-1 font-semibold shadow-sm ${
                    edits.overlayBg ? 'bg-black/65' : 'bg-transparent drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]'
                  } ${overlayPositionClass(edits.overlayPosition)} ${overlaySizeClass(edits.overlaySize)} ${overlayTextColorClass(edits.overlayColor)}`}
                >
                  {edits.overlayText}
                </div>
              ) : null}
            </div>
          </div>

          {/* Kontrol Pemutar, Loop Trim & Timeline Dual-Handle */}
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  disabled={previewStatus !== 'ready'}
                  className="btn-primary h-8 px-3 text-xs"
                >
                  {isPlaying ? 'Jeda' : 'Putar'}
                </button>
                {previewSrcOverride ? null : (
                  <button
                    type="button"
                    onClick={() => void handleSaveFrame()}
                    disabled={previewStatus !== 'ready' || isBusy || frameSaving}
                    className="btn-outline h-8 px-3 text-xs"
                    title="Simpan frame pada posisi pemutar saat ini"
                  >
                    {frameSaving ? 'Menyimpan Frame…' : 'Simpan Frame (PNG)'}
                  </button>
                )}
                <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={loopTrim}
                    onChange={(event) => setLoopTrim(event.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  Loop Potongan
                </label>
              </div>
              <span className="mono text-xs text-[var(--text-secondary)]">
                {formatTimecode(previewTime)} / {formatTimecode(maxDuration)}
              </span>
            </div>

            {frameError ? (
              <p className="text-xs font-medium text-[var(--danger)]" role="alert">
                {frameError}
              </p>
            ) : null}

            {/* Dual-Handle Timeline Terpadu */}
            <div className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-3">
              <div className="mb-2 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">Timeline Potongan</span>
                <span className="mono">
                  {formatTimecode(edits.startSeconds)} – {formatTimecode(edits.endSeconds)}
                </span>
              </div>

              <div className="relative flex h-10 items-center md:h-8">
                {/* Track latar */}
                <div className="h-2 w-full rounded-full bg-[var(--border)]" />

                {/* Highlight rentang aktif */}
                <div
                  className="pointer-events-none absolute h-2 rounded-full bg-[var(--accent)]/75"
                  style={{
                    left: `${startPct}%`,
                    width: `${Math.max(0, endPct - startPct)}%`,
                  }}
                />

                {/* Playhead scrubber aktif */}
                <div
                  className="pointer-events-none absolute top-1 bottom-1 w-0.5 bg-[var(--text-primary)]"
                  style={{ left: `${currentPct}%` }}
                />

                {/* Handle Mulai */}
                <input
                  type="range"
                  min={0}
                  max={maxDuration}
                  step={1}
                  value={edits.startSeconds}
                  onChange={(event) => updateStartSeconds(Number(event.target.value), true)}
                  aria-label="Handle waktu mulai"
                  className="dual-range-input absolute inset-0 z-10 h-full w-full"
                />

                {/* Handle Selesai */}
                <input
                  type="range"
                  min={0}
                  max={maxDuration}
                  step={1}
                  value={edits.endSeconds}
                  onChange={(event) => updateEndSeconds(Number(event.target.value), true)}
                  aria-label="Handle waktu selesai"
                  className="dual-range-input absolute inset-0 z-20 h-full w-full"
                />
              </div>

              {previewStatus !== 'error' ? (
                <div className="mt-2">
                  <input
                    id="editor-scrubber"
                    type="range"
                    min={0}
                    max={maxDuration}
                    step={1}
                    value={Math.min(maxDuration, Math.round(previewTime))}
                    onChange={(event) => seekPreviewTo(Number(event.target.value))}
                    className="w-full accent-[var(--text-primary)]"
                    aria-label="Scrubber posisi pratinjau"
                  />
                </div>
              ) : null}

              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5">
                  <label
                    htmlFor="trim-start-input"
                    className="text-xs font-semibold text-[var(--text-secondary)]"
                  >
                    Mulai
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => updateStartSeconds(edits.startSeconds - 1, true)}
                      disabled={edits.startSeconds <= 0}
                      className="mono min-h-[36px] min-w-[38px] rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-semibold text-[var(--text-primary)] disabled:opacity-40 md:min-h-0 md:min-w-0 md:px-1.5 md:py-0.5"
                    >
                      -1s
                    </button>
                    <input
                      id="trim-start-input"
                      type="text"
                      value={startInput}
                      onChange={(event) => setStartInput(event.target.value)}
                      onBlur={handleStartInputBlur}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur();
                      }}
                      className="mono min-h-[36px] w-20 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-center text-xs text-[var(--text-primary)] md:min-h-0 md:py-0.5"
                      aria-label="Waktu mulai format MM:SS"
                    />
                    <button
                      type="button"
                      onClick={() => updateStartSeconds(edits.startSeconds + 1, true)}
                      disabled={edits.startSeconds >= edits.endSeconds - 1}
                      className="mono min-h-[36px] min-w-[38px] rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-semibold text-[var(--text-primary)] disabled:opacity-40 md:min-h-0 md:min-w-0 md:px-1.5 md:py-0.5"
                    >
                      +1s
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5">
                  <label
                    htmlFor="trim-end-input"
                    className="text-xs font-semibold text-[var(--text-secondary)]"
                  >
                    Selesai
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => updateEndSeconds(edits.endSeconds - 1, true)}
                      disabled={edits.endSeconds <= edits.startSeconds + 1}
                      className="mono min-h-[36px] min-w-[38px] rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-semibold text-[var(--text-primary)] disabled:opacity-40 md:min-h-0 md:min-w-0 md:px-1.5 md:py-0.5"
                    >
                      -1s
                    </button>
                    <input
                      id="trim-end-input"
                      type="text"
                      value={endInput}
                      onChange={(event) => setEndInput(event.target.value)}
                      onBlur={handleEndInputBlur}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur();
                      }}
                      className="mono min-h-[36px] w-20 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-center text-xs text-[var(--text-primary)] md:min-h-0 md:py-0.5"
                      aria-label="Waktu selesai format MM:SS"
                    />
                    <button
                      type="button"
                      onClick={() => updateEndSeconds(edits.endSeconds + 1, true)}
                      disabled={edits.endSeconds >= maxDuration}
                      className="mono min-h-[36px] min-w-[38px] rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-semibold text-[var(--text-primary)] disabled:opacity-40 md:min-h-0 md:min-w-0 md:px-1.5 md:py-0.5"
                    >
                      +1s
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Kolom Kanan: Panel Kontrol Edit */}
        <div className="space-y-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4">
          {/* Preset Cepat */}
          <div>
            <p className="text-xs font-semibold text-[var(--text-secondary)]">Preset Cepat</p>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => applyPreset('reels')}
                className="rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                Siap Reels/Shorts
              </button>
              <button
                type="button"
                onClick={() => applyPreset('ringtone')}
                className="rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                Nada Dering MP3
              </button>
            </div>
          </div>

          {/* Rasio Aspek & Reframe */}
          <div>
            <p className="text-xs font-semibold text-[var(--text-secondary)]">Rasio Aspek & Crop</p>
            <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {ASPECT_OPTIONS.map((option) => {
                const active = edits.aspectRatio === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setEdits((prev) => ({ ...prev, aspectRatio: option.value }))}
                    title={option.hint}
                    className={`min-h-[40px] rounded-md border px-2 py-1.5 text-xs font-semibold transition-colors sm:min-h-0 ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                        : 'border-[var(--border)] bg-[var(--background)] text-[var(--text-primary)] hover:border-[var(--text-secondary)]'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            {edits.aspectRatio !== 'original' ? (
              <div className="mt-2.5 space-y-2">
                <div className="grid grid-cols-2 gap-1.5">
                  {(['fill', 'fit'] as FitMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setEdits((prev) => ({ ...prev, fitMode: mode }))}
                      className={`rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                        edits.fitMode === mode
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                          : 'border-[var(--border)] bg-[var(--background)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {mode === 'fill' ? 'Fill / Crop' : 'Fit / Padding'}
                    </button>
                  ))}
                </div>

                {edits.fitMode === 'fill' ? (
                  <div className="rounded-md border border-[var(--border)] bg-[var(--background)] p-2.5">
                    <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                      <span>Posisi Fokus Crop</span>
                      <span className="mono font-medium text-[var(--text-primary)]">
                        {edits.cropFocusPercent}%
                      </span>
                    </div>
                    <div className="mt-1.5 grid grid-cols-3 gap-1">
                      {[
                        { label: 'Atas / Kiri', val: 0 },
                        { label: 'Tengah', val: 50 },
                        { label: 'Bawah / Kanan', val: 100 },
                      ].map((pos) => (
                        <button
                          key={pos.val}
                          type="button"
                          onClick={() =>
                            setEdits((prev) => ({ ...prev, cropFocusPercent: pos.val }))
                          }
                          className={`rounded border px-1.5 py-1 text-[11px] font-medium ${
                            edits.cropFocusPercent === pos.val
                              ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]'
                              : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]'
                          }`}
                        >
                          {pos.label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={edits.cropFocusPercent}
                      onChange={(event) =>
                        setEdits((prev) => ({
                          ...prev,
                          cropFocusPercent: Number(event.target.value),
                        }))
                      }
                      className="mt-2 w-full accent-[var(--accent)]"
                      aria-label="Slider posisi fokus crop"
                    />
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <span>Latar:</span>
                    {(['blur', 'black'] as PadStyle[]).map((style) => (
                      <button
                        key={style}
                        type="button"
                        onClick={() => setEdits((prev) => ({ ...prev, padStyle: style }))}
                        className={`rounded border px-2 py-0.5 text-xs ${
                          edits.padStyle === style
                            ? 'border-[var(--accent)] font-semibold text-[var(--accent)]'
                            : 'border-[var(--border)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {style === 'blur' ? 'Blur' : 'Hitam'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </div>

          {/* Toggle Pengaturan Lanjutan di Mobile */}
          <div className="border-t border-[var(--border)] pt-3 md:hidden">
            <button
              type="button"
              onClick={() => setShowAdvancedMobile((prev) => !prev)}
              aria-expanded={showAdvancedMobile}
              className="btn-outline min-h-[40px] w-full justify-between px-3 text-xs"
            >
              <span>Pengaturan Lanjutan (Orientasi, Warna, Audio, Teks)</span>
              <span className="mono text-[11px] text-[var(--text-secondary)]">
                {showAdvancedMobile ? 'Tutup ▲' : 'Buka ▼'}
              </span>
            </button>
          </div>

          <div className={showAdvancedMobile ? 'space-y-4' : 'hidden space-y-4 md:block'}>
          {/* Orientasi */}
          <div className="border-t border-[var(--border)] pt-3">
            <p className="text-xs font-semibold text-[var(--text-secondary)]">Orientasi</p>
            <div className="mt-2 grid grid-cols-4 gap-1.5">
              {ROTATION_OPTIONS.map((deg) => (
                <button
                  key={deg}
                  type="button"
                  onClick={() => setEdits((prev) => ({ ...prev, rotation: deg }))}
                  className={`mono rounded-md border px-2 py-1.5 text-xs font-medium ${
                    edits.rotation === deg
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                      : 'border-[var(--border)] bg-[var(--background)] text-[var(--text-primary)]'
                  }`}
                >
                  {deg}°
                </button>
              ))}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setEdits((prev) => ({ ...prev, flipHorizontal: !prev.flipHorizontal }))
                }
                className={`rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                  edits.flipHorizontal
                    ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--background)] text-[var(--text-primary)]'
                }`}
              >
                Balik Horizontal
              </button>
              <button
                type="button"
                onClick={() =>
                  setEdits((prev) => ({ ...prev, flipVertical: !prev.flipVertical }))
                }
                className={`rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                  edits.flipVertical
                    ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--background)] text-[var(--text-primary)]'
                }`}
              >
                Balik Vertikal
              </button>
            </div>
          </div>

          {/* Warna & Filter Cepat */}
          <div className="border-t border-[var(--border)] pt-3">
            <p className="text-xs font-semibold text-[var(--text-secondary)]">Warna & Filter Cepat</p>
            <div className="mt-2 grid grid-cols-4 gap-1.5">
              {COLOR_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() =>
                    setEdits((prev) => ({
                      ...prev,
                      colorPreset: preset.value,
                      brightness: preset.brightness,
                      contrast: preset.contrast,
                      saturation: preset.saturation,
                    }))
                  }
                  className={`rounded-md border px-2 py-1 text-xs font-medium ${
                    edits.colorPreset === preset.value
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                      : 'border-[var(--border)] bg-[var(--background)] text-[var(--text-primary)]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="mt-2.5 space-y-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="w-20 text-[var(--text-secondary)]">Kecerahan</span>
                <input
                  type="range"
                  min={-50}
                  max={50}
                  step={2}
                  value={edits.brightness}
                  onChange={(event) =>
                    setEdits((prev) => ({ ...prev, brightness: Number(event.target.value) }))
                  }
                  className="flex-1 accent-[var(--accent)]"
                  aria-label="Kecerahan"
                />
                <span className="mono w-10 text-right text-[var(--text-primary)]">
                  {edits.brightness > 0 ? `+${edits.brightness}` : edits.brightness}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-20 text-[var(--text-secondary)]">Kontras</span>
                <input
                  type="range"
                  min={50}
                  max={150}
                  step={2}
                  value={edits.contrast}
                  onChange={(event) =>
                    setEdits((prev) => ({ ...prev, contrast: Number(event.target.value) }))
                  }
                  className="flex-1 accent-[var(--accent)]"
                  aria-label="Kontras"
                />
                <span className="mono w-10 text-right text-[var(--text-primary)]">
                  {edits.contrast}%
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-20 text-[var(--text-secondary)]">Saturasi</span>
                <input
                  type="range"
                  min={0}
                  max={200}
                  step={5}
                  disabled={edits.colorPreset === 'bw'}
                  value={edits.colorPreset === 'bw' ? 0 : edits.saturation}
                  onChange={(event) =>
                    setEdits((prev) => ({ ...prev, saturation: Number(event.target.value) }))
                  }
                  className="flex-1 accent-[var(--accent)] disabled:opacity-40"
                  aria-label="Saturasi"
                />
                <span className="mono w-10 text-right text-[var(--text-primary)]">
                  {edits.colorPreset === 'bw' ? '0%' : `${edits.saturation}%`}
                </span>
              </div>
            </div>
          </div>

          {/* Kecepatan & Audio */}
          <div className="border-t border-[var(--border)] pt-3">
            <p className="text-xs font-semibold text-[var(--text-secondary)]">Kecepatan Video</p>
            <div className="mt-2 grid grid-cols-5 gap-1">
              {SPEED_OPTIONS.map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => setEdits((prev) => ({ ...prev, speed: spd }))}
                  className={`mono rounded-md border py-1.5 text-xs font-medium ${
                    edits.speed === spd
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                      : 'border-[var(--border)] bg-[var(--background)] text-[var(--text-primary)]'
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>

            <div className="mt-3 flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={edits.muted}
                  onChange={(event) =>
                    setEdits((prev) => ({ ...prev, muted: event.target.checked }))
                  }
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                Bisukan Suara (Mute)
              </label>
              <span className="mono text-xs text-[var(--text-primary)]">
                {edits.muted ? '0%' : `${edits.volumePercent}%`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={200}
              step={5}
              disabled={edits.muted}
              value={edits.volumePercent}
              onChange={(event) =>
                setEdits((prev) => ({ ...prev, volumePercent: Number(event.target.value) }))
              }
              className="mt-1.5 w-full accent-[var(--accent)] disabled:opacity-40"
              aria-label="Volume audio"
            />

            <div className="mt-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">Fade Audio</span>
              <div className="flex gap-1">
                {AUDIO_FADE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={edits.muted || edits.volumePercent === 0}
                    onClick={() =>
                      setEdits((prev) => ({ ...prev, audioFadeSeconds: opt.value }))
                    }
                    className={`rounded border px-2 py-0.5 text-[11px] font-medium disabled:opacity-40 ${
                      edits.audioFadeSeconds === opt.value
                        ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]'
                        : 'border-[var(--border)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Teks / Credit Overlay */}
          <div className="border-t border-[var(--border)] pt-3">
            <label
              htmlFor="overlay-text-input"
              className="block text-xs font-semibold text-[var(--text-secondary)]"
            >
              Teks / Credit Overlay (Opsional)
            </label>
            <input
              id="overlay-text-input"
              type="text"
              maxLength={80}
              placeholder="Contoh: @username"
              value={edits.overlayText}
              onChange={(event) =>
                setEdits((prev) => ({ ...prev, overlayText: event.target.value }))
              }
              className="mt-1.5 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
            />
            <div className="mt-2 grid grid-cols-2 gap-2">
              <select
                value={edits.overlayPosition}
                onChange={(event) =>
                  setEdits((prev) => ({
                    ...prev,
                    overlayPosition: event.target.value as OverlayPosition,
                  }))
                }
                className="select-control h-8 text-xs"
                aria-label="Posisi teks overlay"
              >
                <option value="bottom-left">Kiri Bawah</option>
                <option value="bottom-right">Kanan Bawah</option>
                <option value="top-center">Tengah Atas</option>
              </select>
              <select
                value={edits.overlaySize}
                onChange={(event) =>
                  setEdits((prev) => ({
                    ...prev,
                    overlaySize: event.target.value as OverlaySize,
                  }))
                }
                className="select-control h-8 text-xs"
                aria-label="Ukuran teks overlay"
              >
                <option value="sm">Ukuran Kecil</option>
                <option value="md">Ukuran Sedang</option>
                <option value="lg">Ukuran Besar</option>
              </select>
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {OVERLAY_COLOR_OPTIONS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setEdits((prev) => ({ ...prev, overlayColor: c.value }))}
                    className={`rounded border px-2 py-0.5 text-[11px] font-medium ${c.swatchClass} ${
                      edits.overlayColor === c.value
                        ? 'ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--surface)]'
                        : 'opacity-75'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={edits.overlayBg}
                  onChange={(event) =>
                    setEdits((prev) => ({ ...prev, overlayBg: event.target.checked }))
                  }
                  className="h-3.5 w-3.5 accent-[var(--accent)]"
                />
                Latar Kotak
              </label>
            </div>
          </div>
          </div>

          {/* Kompres & Optimasi WhatsApp */}
          <div className="border-t border-[var(--border)] pt-3">
            <CompressSettings
              idPrefix="editor"
              targetSizeMb={edits.targetSizeMb}
              waHdOptimize={edits.waHdOptimize}
              keepOriginalResolution={edits.keepOriginalResolution}
              enhancePreset={edits.enhancePreset}
              upscaleTarget={edits.upscaleTarget}
              durationSeconds={estimatedOutputDuration}
              muted={edits.muted || edits.volumePercent === 0}
              disabled={isBusy}
              onChange={(patch) =>
                setEdits((prev) => ({
                  ...prev,
                  ...patch,
                  autoScale:
                    patch.keepOriginalResolution !== undefined
                      ? !patch.keepOriginalResolution
                      : prev.autoScale,
                }))
              }
              onUseStatusRatio={() =>
                setEdits((prev) => ({ ...prev, aspectRatio: '9:16', fitMode: 'fill' }))
              }
              onApplyStatusWaPreset={() =>
                setEdits((prev) => {
                  if (prev.aspectRatio === '9:16') return prev;
                  const video = videoRef.current;
                  const sourceVertical =
                    !!video && video.videoWidth > 0 && video.videoHeight > video.videoWidth;
                  // Video sumber yang sudah vertikal (rasio Asli) dipertahankan; selain itu
                  // setel 9:16 agar siap Status WhatsApp.
                  if (sourceVertical && prev.aspectRatio === 'original') return prev;
                  return { ...prev, aspectRatio: '9:16', fitMode: 'fill' };
                })
              }
            />
          </div>

          {/* Format Output & Tombol Terapkan & Unduh / Batalkan */}
          <div className="space-y-2.5 border-t border-[var(--border)] pt-3">
            <div>
              <label
                htmlFor="edit-output-format"
                className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]"
              >
                Format & Resolusi Output
              </label>
              <select
                id="edit-output-format"
                value={edits.outputFormat}
                disabled={isBusy}
                onChange={(event) =>
                  setEdits((prev) => ({
                    ...prev,
                    outputFormat: event.target.value as EditOutputFormat,
                  }))
                }
                className="select-control h-9 text-xs"
              >
                {OUTPUT_FORMAT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {edits.outputFormat === 'gif' || edits.outputFormat === 'webp' ? (
                <p className="mt-1.5 text-[11px] leading-4 text-[var(--warning)]">
                  Animasi dibatasi {MAX_ANIMATED_SECONDS} detik pertama dari potongan. Durasi saat ini{' '}
                  {Math.round(estimatedOutputDuration)} detik
                  {estimatedOutputDuration > MAX_ANIMATED_SECONDS
                    ? ` — otomatis dipotong ke ${MAX_ANIMATED_SECONDS} detik.`
                    : '.'}
                </p>
              ) : null}
            </div>

            {isEditDownloading && typeof downloadState.progress === 'number' ? (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                  <div
                    className="h-full bg-[var(--accent)] transition-all duration-200"
                    style={{ width: `${Math.min(100, Math.max(4, downloadState.progress))}%` }}
                  />
                </div>
              </div>
            ) : null}

            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={() => onApplyAndDownload(edits)}
                disabled={isBusy}
                className="btn-primary min-h-[44px] w-full text-sm sm:h-10 sm:min-h-0 sm:flex-1"
              >
                {stageLabel(downloadState)}
              </button>
              {isEditDownloading ? (
                <button
                  type="button"
                  onClick={onCancelDownload}
                  className="btn-outline min-h-[44px] w-full border-[var(--danger)] px-3 text-sm text-[var(--danger)] sm:h-10 sm:min-h-0 sm:w-auto"
                >
                  Batalkan
                </button>
              ) : null}
            </div>

            {downloadState.status === 'done' &&
            downloadState.mode === 'edited' &&
            downloadState.downloadUrl ? (
              <a
                href={downloadState.downloadUrl}
                download={downloadState.filename || true}
                rel="noopener"
                className="btn-primary min-h-[44px] w-full text-sm sm:h-10 sm:min-h-0"
              >
                {edits.outputFormat === 'mp3'
                  ? 'Simpan Audio MP3 Sekarang'
                  : edits.outputFormat === 'gif'
                    ? 'Simpan GIF Animasi'
                    : edits.outputFormat === 'webp'
                      ? 'Simpan Sticker WebP'
                      : 'Simpan Video HD Sekarang'}
              </a>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
